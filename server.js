const express = require('express');
const path = require('path');
const fs = require('fs');
const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());

const GITHUB_OWNER = 'mis86ignat2-ai';
const GITHUB_REPO = 'exalert-radar-server';
const FILE_PATH = 'cameras.json';
const OSM_CACHE_FILE = 'osm_cache.json';
const GITHUB_TOKEN = process.env.GITHUB_TOKEN;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin123';

let cachedOsmCameras = fs.existsSync(OSM_CACHE_FILE)
  ? JSON.parse(fs.readFileSync(OSM_CACHE_FILE, 'utf8'))
  : [];
let lastOsmFetch = 0;

// Încarcă camerele tale din GitHub / local
async function getCustomCameras() {
  if (GITHUB_TOKEN) {
    try {
      const res = await fetch(`https://github.com{GITHUB_OWNER}/${GITHUB_REPO}/contents/${FILE_PATH}`, {
        headers: {
          Authorization: `Bearer ${GITHUB_TOKEN}`,
          Accept: 'application/vnd.github.v3+json',
          'User-Agent': 'exalert-radar-server'
        }
      });
      if (res.ok) {
        const data = await res.json();
        const content = Buffer.from(data.content, 'base64').toString('utf8');
        return { cameras: JSON.parse(content), sha: data.sha };
      }
    } catch (e) {
      console.error('Eroare citire GitHub:', e.message);
    }
  }
  const localData = fs.existsSync(FILE_PATH) ? JSON.parse(fs.readFileSync(FILE_PATH, 'utf8')) : [];
  return { cameras: localData, sha: null };
}

// Salvează permanent în GitHub
async function saveCustomCameras(cameras, sha, commitMessage) {
  fs.writeFileSync(FILE_PATH, JSON.stringify(cameras, null, 2));
  if (!GITHUB_TOKEN) throw new Error('Lipseste GITHUB_TOKEN in Render!');

  const contentBase64 = Buffer.from(JSON.stringify(cameras, null, 2)).toString('base64');
  const body = {
    message: commitMessage || 'Actualizare camere din panou',
    content: contentBase64
  };
  if (sha) body.sha = sha;

  const res = await fetch(`https://github.com{GITHUB_OWNER}/${GITHUB_REPO}/contents/${FILE_PATH}`, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${GITHUB_TOKEN}`,
      Accept: 'application/vnd.github.v3+json',
      'User-Agent': 'exalert-radar-server',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(body)
  });

  if (!res.ok) {
    const err = await res.text();
    throw new Error('Eroare salvare GitHub: ' + err);
  }
}

// Descarcă toate camerele rutiere din România (rapid, cu 3 servere de rezervă)
async function fetchAllRomaniaRoadCameras(force = false) {
  if (!force && Date.now() - lastOsmFetch < 6 * 3600 * 1000 && cachedOsmCameras.length > 0) {
    return cachedOsmCameras;
  }

  const overpassQuery = `
    [out:json][timeout:30];
    (
      node["highway"="speed_camera"](43.6,20.2,48.3,29.8);
      node["man_made"="surveillance"]["surveillance"="traffic"](43.6,20.2,48.3,29.8);
      node["enforcement"](43.6,20.2,48.3,29.8);
      node["highway"="toll_gantry"](43.6,20.2,48.3,29.8);
    );
    out body;
  `;

  const servers = [
    'https://kumi.systems',
    'https://overpass-api.de',
    'https://overpass-api.de'
  ];

  for (const endpoint of servers) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 25000);

      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': 'ExAlertRadarServer/1.0'
        },
        body: 'data=' + encodeURIComponent(overpassQuery),
        signal: controller.signal
      });
      clearTimeout(timer);

      if (response.ok) {
        const data = await response.json();
        const mapped = (data.elements || [])
          .filter(el => el.lat && el.lon)
          .map(el => {
            const tags = el.tags || {};
            const op = (tags.operator || '').toUpperCase();
            const desc = (tags.description || tags.note || tags.name || '').toUpperCase();

            let type = 'RADAR';
            if (tags.highway === 'traffic_signals') {
              type = 'SEMAFOR';
            } else if (desc.includes('RAR') || desc.includes('ITP') || op.includes('RAR')) {
              type = 'ITP';
            } else if (
              tags.highway === 'toll_gantry' ||
              tags.man_made === 'surveillance' ||
              op.includes('CNAIR') ||
              op.includes('CNADNR') ||
              desc.includes('ROVINIETA') ||
              desc.includes('CNAIR')
            ) {
              type = 'CNAIR';
            }

            return {
              id: `osm_${el.id}`,
              name: tags.name || tags.ref || (type === 'CNAIR' ? 'Cameră Rutieră / CNAIR' : 'Cameră Radar Rutieră'),
              type,
              lat: el.lat,
              lng: el.lon,
              bearing: tags.direction ? parseInt(tags.direction, 10) || -1 : -1,
              bidirectional: !tags.direction,
              source: 'OSM'
            };
          });

        if (mapped.length > 0) {
          cachedOsmCameras = mapped;
          lastOsmFetch = Date.now();
          fs.writeFileSync(OSM_CACHE_FILE, JSON.stringify(cachedOsmCameras));
          console.log(`Sincronizat ${cachedOsmCameras.length} camere din ${endpoint}`);
          return cachedOsmCameras;
        }
      }
    } catch (e) {
      console.error(`Eroare pe ${endpoint}:`, e.message);
    }
  }

  return cachedOsmCameras;
}
// Pagina principală -> Panoul de administrare
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

// Lista doar cu camerele tale personalizate
app.get('/api/custom', async (req, res) => {
  const { cameras } = await getCustomCameras();
  res.json(cameras);
});

// Adăugare sau editare cameră
app.post('/api/custom', async (req, res) => {
  const { password, camera } = req.body;
  if (password !== ADMIN_PASSWORD) {
    return res.status(401).json({ error: 'Parolă incorectă!' });
  }
  try {
    const { cameras, sha } = await getCustomCameras();
    const index = cameras.findIndex(c => c.id === camera.id);
    if (index >= 0) {
      cameras[index] = camera;
    } else {
      cameras.push(camera);
    }
    await saveCustomCameras(cameras, sha, `Adaugat/Modificat ${camera.id}`);
    res.json({ success: true, cameras });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Ștergere cameră
app.delete('/api/custom/:id', async (req, res) => {
  const password = req.headers['x-admin-password'];
  if (password !== ADMIN_PASSWORD) {
    return res.status(401).json({ error: 'Parolă incorectă!' });
  }
  try {
    const { cameras, sha } = await getCustomCameras();
    const filtered = cameras.filter(c => c.id !== req.params.id);
    await saveCustomCameras(filtered, sha, `Sters ${req.params.id}`);
    res.json({ success: true, cameras: filtered });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Ruta completă: camerele tale + toate camerele rutiere din România
app.get('/api/alerts', async (req, res) => {
  const force = req.query.refresh === '1';
  const [{ cameras: customCameras }, osmCameras] = await Promise.all([
    getCustomCameras(),
    fetchAllRomaniaRoadCameras(force)
  ]);
  res.json([...customCameras, ...osmCameras]);
});

// Descărcare directă fișier JSON cu toate camerele (tale + toată România)
app.get('/api/download', async (req, res) => {
  const [{ cameras: customCameras }, osmCameras] = await Promise.all([
    getCustomCameras(),
    fetchAllRomaniaRoadCameras(false)
  ]);
  res.setHeader('Content-Disposition', 'attachment; filename="toate_camerele_romania.json"');
  res.setHeader('Content-Type', 'application/json');
  res.send(JSON.stringify([...customCameras, ...osmCameras], null, 2));
});

app.listen(PORT, () => {
  console.log(`Server activ pe portul ${PORT}`);
  fetchAllRomaniaRoadCameras(true);
});
