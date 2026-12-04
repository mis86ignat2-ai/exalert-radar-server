const express = require('express');
const path = require('path');
const fs = require('fs');
const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());

const GITHUB_OWNER = 'mis86ignat2-ai';
const GITHUB_REPO = 'exalert-radar-server';
const FILE_PATH = 'cameras.json';
const GITHUB_TOKEN = process.env.GITHUB_TOKEN;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin123';

let cachedOsmCameras = [];
let lastOsmFetch = 0;

// Încarcă camerele locale / din GitHub
async function getCustomCameras() {
  if (GITHUB_TOKEN) {
    try {
      const res = await fetch(`https://github.com{GITHUB_OWNER}/${GITHUB_REPO}/contents/${FILE_PATH}`, {
        headers: {
          Authorization: `Bearer ${GITHUB_TOKEN}`,
          Accept: 'application/vnd.github.v3+json'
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
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(body)
  });

  if (!res.ok) {
    const err = await res.text();
    throw new Error('Eroare salvare GitHub: ' + err);
  }
}

// Pagina principală -> Panoul de administrare
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

// Lista doar cu camerele tale personalizate (pentru panoul admin)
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

// Ruta pentru tableta din mașină (combină camerele tale + OpenStreetMap)
app.get('/api/alerts', async (req, res) => {
  const { cameras: customCameras } = await getCustomCameras();

  // Reîmprospătează OpenStreetMap o dată la 6 ore
  if (Date.now() - lastOsmFetch > 6 * 3600 * 1000 || cachedOsmCameras.length === 0) {
    try {
      const overpassQuery = `
        [out:json][timeout:25];
        area["ISO3166-1"="RO"][admin_level=2]->.searchArea;
        (
          node["highway"="speed_camera"](area.searchArea);
          node["man_made"="surveillance"]["surveillance"="traffic"](area.searchArea);
          node["highway"="traffic_signals"]["enforcement"="yes"](area.searchArea);
        );
        out body;
      `;
      const response = await fetch('https://overpass-api.de', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'data=' + encodeURIComponent(overpassQuery)
      });
      if (response.ok) {
        const data = await response.json();
        cachedOsmCameras = (data.elements || []).map(el => {
          const tags = el.tags || {};
          let type = 'RADAR';
          if (tags.highway === 'traffic_signals') {
            type = 'SEMAFOR';
          } else if (tags.man_made === 'surveillance' || (tags.operator && tags.operator.toUpperCase().includes('CNAIR'))) {
            type = 'CNAIR';
          }
          return {
            id: `osm_${el.id}`,
            type,
            lat: el.lat,
            lng: el.lon,
            bearing: tags.direction ? parseInt(tags.direction, 10) || -1 : -1,
            bidirectional: !tags.direction
          };
        });
        lastOsmFetch = Date.now();
      }
    } catch (e) {
      console.error('OSM timeout, folosesc cache-ul:', e.message);
    }
  }

  res.json([...customCameras, ...cachedOsmCameras]);
});

app.listen(PORT, () => console.log(`Server activ pe portul ${PORT}`));
