/**
 * The demo's landing page: what this is, what it is not, and a few calls anyone can run in a minute. It is served by the
 * demo server itself and posts to /demo/call, so the answers on the page are the tools' real answers over the sample
 * dataset - not screenshots, and not recorded output.
 */

export const DEMO_EXAMPLES: { label: string; tool: string; args: Record<string, unknown> }[] = [
	{ label: "Who am I", tool: "portal_whoami", args: {} },
	{ label: "Search my items", tool: "portal_search", args: { max_items: 5 } },
	{ label: "What is public?", tool: "portal_audit", args: { action: "public", scope: "org" } },
	{ label: "Parcels zoned AG", tool: "portal_layer_read", args: { action: "query", target: "a1b2c3d4e5f60718293a4b5c6d7e8f01", where: "ZONING = 'AG'", limit: 5 } },
	{ label: "Street lights out", tool: "portal_layer_read", args: { action: "query", target: "b2c3d4e5f60718293a4b5c6d7e8f0112", where: "STATUS = 'OUT'" } },
	{ label: "Acreage by zoning", tool: "portal_layer_read", args: { action: "stats", target: "a1b2c3d4e5f60718293a4b5c6d7e8f01", stats: ["sum:ACRES"], group_by: "ZONING" } },
	{ label: "Layer schema", tool: "portal_layer_read", args: { action: "describe", target: "c3d4e5f60718293a4b5c6d7e8f011223" } },
	{ label: "What uses this layer?", tool: "portal_item", args: { action: "dependencies", item_id: "a1b2c3d4e5f60718293a4b5c6d7e8f01" } },
];

export function demoPage(tools: string[], version: string): string {
	const examples = JSON.stringify(DEMO_EXAMPLES);
	return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>ArcGIS Web MCP - read-only demo</title>
<style>
:root{color-scheme:light dark;--fg:#1c2530;--muted:#5b6b7c;--line:#d5dde5;--bg:#fff;--code:#f4f7fa;--accent:#1d6fb8}
@media (prefers-color-scheme:dark){:root{--fg:#e7edf3;--muted:#9fb0c0;--line:#2c3846;--bg:#10161d;--code:#18212b;--accent:#63a9e6}}
*{box-sizing:border-box}body{margin:0;font:16px/1.55 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:var(--fg);background:var(--bg)}
main{max-width:900px;margin:0 auto;padding:28px 20px 60px}h1{font-size:1.6rem;margin:.2em 0 .3em}
p.lead{color:var(--muted);margin-top:0}.note{border-left:3px solid var(--accent);padding:10px 14px;background:var(--code);margin:18px 0}
.btns{display:flex;flex-wrap:wrap;gap:8px;margin:14px 0}button{font:inherit;padding:7px 12px;border:1px solid var(--line);background:var(--code);color:var(--fg);border-radius:7px;cursor:pointer}
button:hover{border-color:var(--accent)}pre{background:var(--code);border:1px solid var(--line);border-radius:8px;padding:14px;overflow:auto;max-height:520px;font-size:13px;line-height:1.45}
code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace}footer{margin-top:40px;color:var(--muted);font-size:14px;border-top:1px solid var(--line);padding-top:14px}
a{color:var(--accent)}.row{display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin:6px 0}.row label{color:var(--muted);font-size:14px}
input,select{font:inherit;padding:6px 8px;border:1px solid var(--line);border-radius:6px;background:var(--bg);color:var(--fg)}
</style></head><body><main>
<h1>ArcGIS Web MCP - read-only demo</h1>
<p class="lead">The real server, six of its read tools, and a sample portal that exists only here.</p>

<div class="note"><strong>What this is.</strong> A live instance of the MCP server with a small invented portal ("Riverside County GIS, sample"): 8 items, 3 feature layers, 3 groups. Every answer below is the server's own answer over that dataset. <strong>What it is not:</strong> it has no ArcGIS account, no credentials and no network access, so it cannot read or change any real portal - yours or anyone's. Nothing you type is stored; the page keeps no history.</div>

<p>Pick a call, or write your own arguments:</p>
<div class="btns" id="btns"></div>
<div class="row"><label>tool</label><select id="tool"></select><label>arguments (JSON)</label><input id="args" size="46" value="{}"></div>
<div class="btns"><button id="run">Run</button><button id="clear">Clear</button></div>
<pre id="out">// the answer appears here</pre>

<h2>Connect an MCP client</h2>
<p>This demo also speaks MCP over Streamable HTTP at <code id="mcp">/mcp</code>, with no sign-in and the same read-only
tools. Point a client at it the way the docs describe, and the model sees the sample portal:</p>
<pre id="mcpjson"></pre>

<footer>Tools here: <code>${tools.join("</code>, <code>")}</code>. Version ${version}. This demo is part of
<a href="https://github.com/mahmoudamgad/arcgis-portal-hub">arcgis-portal-hub</a>; run it yourself with
<code>npx arcgis-web-mcp --demo</code>.</footer>
</main><script>
const EXAMPLES = ${examples};
const out = document.getElementById("out");
const toolSel = document.getElementById("tool");
const argsIn = document.getElementById("args");
for (const name of ${JSON.stringify(tools)}) { const o = document.createElement("option"); o.value = o.textContent = name; toolSel.appendChild(o); }
const btns = document.getElementById("btns");
for (const ex of EXAMPLES) {
  const b = document.createElement("button");
  b.textContent = ex.label;
  b.onclick = () => { toolSel.value = ex.tool; argsIn.value = JSON.stringify(ex.args); run(ex.tool, ex.args); };
  btns.appendChild(b);
}
function show(text) { out.textContent = text; }
async function run(tool, args) {
  show("// running " + tool + " ...");
  try {
    const res = await fetch("demo/call", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ tool, args }) });
    const body = await res.json();
    show(JSON.stringify(body, null, 2));
  } catch (e) { show("// the demo did not answer: " + e); }
}
document.getElementById("run").onclick = () => {
  let args = {};
  try { args = argsIn.value.trim() ? JSON.parse(argsIn.value) : {}; }
  catch (e) { show("// arguments must be JSON: " + e.message); return; }
  run(toolSel.value, args);
};
document.getElementById("clear").onclick = () => show("// the answer appears here");
const origin = location.origin;
document.getElementById("mcp").textContent = origin + "/mcp";
document.getElementById("mcpjson").textContent = JSON.stringify({ mcpServers: { "arcgis-demo": {
  type: "http", url: origin + "/mcp" } } }, null, 2);
</script></body></html>`;
}
