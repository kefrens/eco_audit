import { useState } from 'react';


function getDigitalCarbonRating(r) {
const co2 = r && r.co2g != null ? Number(r.co2g) : null;
// Prefer CO2 thresholds (SWD v4 grams/pageview)
if (co2 != null) {
  if (co2 < 0.040) return 'A+';
  if (co2 < 0.079) return 'A';
  if (co2 < 0.145) return 'B';
  if (co2 < 0.209) return 'C';
  if (co2 < 0.278) return 'D';
  if (co2 < 0.359) return 'E';
  return 'F';
}
// Fallback: use transfer size thresholds (KB) from HTTP Archive percentiles
const kb = r && r.totalBytes ? r.totalBytes/1024 : null;
if (kb != null) {
  if (kb < 272.51) return 'A+';
  if (kb < 531.15) return 'A';
  if (kb < 975.85) return 'B';
  if (kb < 1410.39) return 'C';
  if (kb < 1875.01) return 'D';
  if (kb < 2419.56) return 'E';
  return 'F';
}
return '-';
}


export default function App() {
const [text, setText] = useState('');
const [running, setRunning] = useState(false);
const [results, setResults] = useState([]);
const [progress, setProgress] = useState(0);


const analyze = async () => {
const urls = text
.split(/\r?\n/)
.map(s => s.trim())
.filter(Boolean);
if (urls.length === 0) return;


setRunning(true);
setResults([]);
setProgress(0);
let timer;
const startProgress = () => {
let current = 0;
timer = setInterval(() => {
current = Math.min(current + 2, 90);
setProgress(current);
}, 400);
};
startProgress();
try {
const resp = await fetch('http://localhost:3001/analyze', {
method: 'POST',
headers: { 'Content-Type': 'application/json' },
body: JSON.stringify({ urls })
});
const data = await resp.json();
setResults(data);
setProgress(100);
} catch (err) {
alert('Erreur : ' + err.message);
} finally {
if (timer) clearInterval(timer);
setRunning(false);
}
};


return (
<div className="min-h-screen p-8 bg-gray-50">
<div className="max-w-4xl mx-auto bg-white p-6 rounded shadow">
<h1 className="text-2xl font-bold mb-4">EcoAudit — ex. rapide</h1>


<p className="text-sm text-gray-600 mb-2">Colle les URLs (une par ligne) :</p>
<textarea
value={text}
onChange={e => setText(e.target.value)}
rows={6}
className="w-full border rounded p-2 mb-3"
/>


<div className="flex gap-2 mb-4">
<button
onClick={analyze}
disabled={running}
className="px-4 py-2 bg-green-600 text-white rounded disabled:opacity-60"
>
{running ? 'Analyse en cours…' : 'Lancer l\'analyse'}
</button>
</div>


{running || progress > 0 ? (
<div className="mb-4">
<div className="h-3 w-full bg-gray-200 rounded">
<div
className="h-3 bg-green-600 rounded transition-all"
style={{ width: progress + '%' }}
/>
</div>
<div className="text-xs text-gray-600 mt-1">{Math.round(progress)}%</div>
</div>
) : null}


<div>
<h2 className="text-xl font-semibold mb-2">Résultats</h2>
<table className="w-full table-auto border-collapse">
<thead>
<tr className="text-left">
<th className="border p-2">URL</th>
<th className="border p-2">Perf</th>
<th className="border p-2">Green</th>
<th className="border p-2">Taille (KB)</th>
<th className="border p-2">CO₂ (g)</th>
<th className="border p-2">Rating</th>
<th className="border p-2">Erreur</th>
</tr>
</thead>
<tbody>
{results.map((r, i) => (
<tr key={i}>
<td className="border p-2 align-top">{r.url}</td>
<td className="border p-2">{r.performance !== null ? Math.round(r.performance * 100) : '-'}</td>
<td className="border p-2">{r.green === true ? '✓' : r.green === false ? '×' : '-'}</td>
<td className="border p-2">{r.totalBytes ? (r.totalBytes/1024).toFixed(1) : '-'}</td>
<td className="border p-2">{r.co2g ? Number(r.co2g).toFixed(3) : '-'}</td>
<td className="border p-2">{getDigitalCarbonRating(r)}</td>
<td className="border p-2 text-red-600">{r.error || ''}</td>
</tr>
))}
</tbody>
</table>

<div className="mt-4">
<button
onClick={() => {
  if (!results.length) return;
  const headers = ['url','performance','green','totalBytes','co2g','rating','error'];
  const rows = results.map(r => [
    r.url ?? '',
    r.performance != null ? Math.round(r.performance * 100) : '',
    r.green === true ? 'true' : r.green === false ? 'false' : '',
    r.totalBytes ?? '',
    r.co2g != null ? Number(r.co2g).toFixed(6) : '',
    getDigitalCarbonRating(r),
    r.error ?? ''
  ]);
  const csv = [headers, ...rows]
    .map(cols => cols.map(val => {
      const s = String(val).replaceAll('"', '""');
      return '"' + s + '"';
    }).join(','))
    .join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'eco-audit.csv';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}}
className="px-3 py-2 bg-blue-600 text-white rounded disabled:opacity-60"
disabled={!results.length}
>
Exporter CSV
</button>
</div>
</div>
</div>
</div>
);
}