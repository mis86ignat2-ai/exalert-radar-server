const express = require('express');
const app = express();
const PORT = process.env.PORT || 3000;

// Aici poți adăuga oricând manual camere noi CNAIR, radare sau tronsoane de viteză medie
const customCameras = [
  {
    id: "cnair_sendreni_gl",
    type: "CNAIR",
    lat: 45.4116,
    lng: 27.9255,
    bidirectional: true
  },
  {
    id: "cnair_vanatori_gl",
    type: "CNAIR",
    lat: 45.5180,
    lng: 28.0195,
    bidirectional: true
  },
  {
    id: "medie_dn1_start",
    type: "MEDIE_START",
    zone_id: "tronson_dn1_1",
    lat: 44.6512,
    lng: 26.0715,
    bearing: 350,
    bidirectional: false
  },
  {
    id: "medie_dn1_end",
    type: "MEDIE_END",
    zone_id: "tronson_dn1_1",
    lat: 44.7120,
    lng: 26.0650,
    bearing: 350,
    bidirectional: false
  }
];

app.get('/', (req, res) => {
  res.send('Serverul ExAlert Radar funcționează! Folosește /api/alerts pentru lista de camere.');
});

app.get('/api/alerts', async (req, res) => {
  try {
    // Interogăm OpenStreetMap pentru toate camerele radar, supraveghere trafic CNAIR și semafoare cu cameră din România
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

    const data = await response.json();
    const osmCameras = (data.elements || []).map(el => {
      const tags = el.tags || {};
      let type = "RADAR";

      if (tags.highway === "traffic_signals") {
        type = "SEMAFOR";
      } else if (tags.man_made === "surveillance" || (tags.operator && tags.operator.toUpperCase().includes("CNAIR"))) {
        type = "CNAIR";
      }

      let bearing = -1;
      let bidirectional = true;
      if (tags.direction && !isNaN(parseFloat(tags.direction))) {
        bearing = parseFloat(tags.direction);
        bidirectional = false;
      }

      return {
        id: "osm_" + el.id,
        type: type,
        lat: el.lat,
        lng: el.lon,
        bearing: bearing,
        bidirectional: bidirectional
      };
    });

    const allAlerts = [...customCameras, ...osmCameras];
    res.json(allAlerts);

  } catch (error) {
    // Dacă serverul OpenStreetMap este temporar ocupat, trimitem lista noastră personalizată
    res.json(customCameras);
  }
});

app.listen(PORT, () => {
  console.log(`Server ExAlert Radar pornit pe portul ${PORT}`);
});
