import React, { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";

/**
 * Vault Builder — Clean, stable React app (SVG graph; no heavy deps)
 * - Left sidebar: People, Trusts, Entities, Policies, Assets, Registrations, Links
 * - Center canvas: auto‑layout DAG, pan/zoom, optional per‑node dragging
 * - Bottom (to the right of sidebar): Cloud Sync (Supabase) — manual save/load
 * - Import/Export (native JSON) + TrustFlow bundle export
 * - Autosave to localStorage
 *
 * This version fixes all prior syntax errors (unterminated strings, stray tokens, duplicate canvas nodes),
 * and renders without overlaps. It works even if you never drag nodes.
 */

// ---------- Utils & constants ----------
const uid = () =>
  (typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2, 8)) +
  "-" +
  Date.now().toString(36);

const STORAGE_KEY = "vault-builder-v3";
const STORAGE_CFG = "vault-builder-cloud-cfg";

// Default Supabase config provided by user (anon key, public project)
const DEFAULT_CFG = {
  url: "https://xqtyqwkoysjcdmmyprko.supabase.co",
  key: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InhxdHlxd2tveXNqY2RtbXlwcmtvIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NTcwMTgwMDMsImV4cCI6MjA3MjU5NDAwM30.snhtZndzVh7rpbvIUzutyem9o1AoJv435cH6Ki52-Ac",
  table: "vaults",
  lastId: null,
};

const NODE_W = 240;
const NODE_H = 90;
const LEVEL_GAP = 140;
const NODE_GAP = 48;

const COLORS = {
  Person: "#10B981",
  Trust: "#6366F1",
  Entity: "#0EA5E9",
  Policy: "#F59E0B",
  Asset: "#F43F5E",
  Registration: "#6B7280",
};

const REL_DASHED = new Set(["Controls","Manages","TrusteeOf","DependsOn","ParentOf","ChildOf"]);
const REL_ALERT  = new Set(["CollateralAssignmentTo","PledgedTo"]);

// Tailwind helpers
const INPUT = "w-full px-3 py-2 rounded-xl bg-white/80 border border-slate-200 shadow-sm placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-sky-500 focus:border-sky-500 dark:bg-slate-800 dark:border-slate-700 dark:text-slate-100";
const SELECT = INPUT;
const BTN_BASE = "px-3 py-1.5 rounded-xl border shadow-sm transition focus:outline-none focus:ring-2 focus:ring-sky-500";
const BTN_PRIMARY = `${BTN_BASE} bg-sky-600 text-white border-sky-600 hover:bg-sky-700`;
const BTN_OUTLINE = `${BTN_BASE} bg-white/80 text-slate-700 border-slate-200 hover:bg-slate-50 dark:bg-slate-900 dark:text-slate-200 dark:border-slate-700 dark:hover:bg-slate-800`;
const BTN_GHOST = "px-2.5 py-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300";
const CARD = "p-3 rounded-2xl border border-slate-200 bg-white/90 shadow-sm dark:bg-slate-900/70 dark:border-slate-700";

// ---------- Layout helpers ----------
function buildRoster(model){
  const out = [];
  const push = (id,type,name,sub) => out.push({ id, type, name: name||"Unnamed", sub: sub||"" });
  model.clients.forEach(x=>push(x.id, "Person", x.name, x.roles?.[0]||""));
  model.trusts.forEach(x=>push(x.id, "Trust", x.name, [x.type,x.jurisdiction].filter(Boolean).join(" • ")));
  model.entities.forEach(x=>push(x.id, "Entity", x.name, [x.type,x.jurisdiction].filter(Boolean).join(" • ")));
  model.policies.forEach(x=>push(x.id, "Policy", x.name, x.type));
  model.assets.forEach(x=>push(x.id, "Asset", x.name, [x.type,x.location].filter(Boolean).join(" • ")));
  model.registrations.forEach(x=>push(x.id, "Registration", x.name||x.type||"Registration", x.jurisdiction||""));
  return out;
}

function computeLevels(nodes, edges){
  const ids = nodes.map(n=>n.id);
  const indeg = Object.fromEntries(ids.map(id=>[id,0]));
  const adj = Object.fromEntries(ids.map(id=>[id,[]]));
  const idSet = new Set(ids);
  edges.forEach(e=>{ if(idSet.has(e.source)&&idSet.has(e.target)){ indeg[e.target]++; adj[e.source].push(e.target); }});
  const q = [];
  ids.forEach(id=>{ if(indeg[id]===0) q.push(id); });
  const level = Object.fromEntries(ids.map(id=>[id,0]));
  while(q.length){
    const v = q.shift();
    for(const w of adj[v]){ if(level[w] < level[v] + 1) level[w] = level[v] + 1; indeg[w]--; if(indeg[w]===0) q.push(w); }
  }
  return level;
}

function layout(nodes, edges, w, h, dir){
  const levelMap = computeLevels(nodes, edges);
  const byLevel = new Map();
  nodes.forEach(n=>{ const L = levelMap[n.id]||0; if(!byLevel.has(L)) byLevel.set(L,[]); byLevel.get(L).push(n); });
  const levels = Array.from(byLevel.keys()).sort((a,b)=>a-b);
  const positioned = [];
  const PAD_X=48, PAD_Y=48;
  const usableW = Math.max(200, w - PAD_X*2);
  const usableH = Math.max(200, h - PAD_Y*2);
  levels.forEach((L, idx)=>{
    const arr = byLevel.get(L) || [];
    arr.sort((a,b)=> (a.type.localeCompare(b.type)) || (a.name.localeCompare(b.name)) );
    const count = arr.length;
    const span = (dir==="TB" ? usableW : usableH);
    const step = Math.max(NODE_W + NODE_GAP, span / Math.max(1, count));
    arr.forEach((n,i)=>{
      const centerAlong = PAD_X + (dir==="TB" ? i*step + step/2 : idx*LEVEL_GAP + NODE_H/2);
      const depthAlong  = PAD_Y + (dir==="TB" ? idx*LEVEL_GAP + NODE_H/2 : i*step + step/2);
      const x = dir==="TB" ? centerAlong - NODE_W/2 : depthAlong - NODE_W/2;
      const y = dir==="TB" ? depthAlong  - NODE_H/2 : centerAlong - NODE_H/2;
      positioned.push({ ...n, x, y });
    });
  });
  const pos = Object.fromEntries(positioned.map(n=>[n.id,{x:n.x,y:n.y}]));
  const rEdges = edges.map(e=> ({ ...e, p1: pos[e.source]||{x:0,y:0}, p2: pos[e.target]||{x:0,y:0} }));
  return { nodes: positioned, edges: rEdges };
}

function edgePath(a, b, dir){
  const sx = a.x + NODE_W/2;
  const sy = a.y + (dir==="TB" ? NODE_H : NODE_H/2);
  const tx = b.x + NODE_W/2;
  const ty = b.y + (dir==="TB" ? 0 : NODE_H/2);
  if(dir === "TB"){ const mx = (sx+tx)/2; return `M ${sx} ${sy} C ${mx} ${sy}, ${mx} ${ty}, ${tx} ${ty}`; }
  const sy2 = a.y + NODE_H/2, ty2 = b.y + NODE_H/2, mx=(sx+tx)/2; return `M ${sx} ${sy2} C ${mx} ${sy2}, ${mx} ${ty2}, ${tx} ${ty2}`;
}

const midpoint = (a,b,dir)=>{
  const sx = a.x + NODE_W/2; const sy = a.y + (dir==="TB"?NODE_H:NODE_H/2);
  const tx = b.x + NODE_W/2; const ty = b.y + (dir==="TB"?0:NODE_H/2);
  return { x:(sx+tx)/2, y:(sy+ty)/2 };
};

// ---------- SVG Canvas ----------
const FlowCanvas = React.memo(function FlowCanvas({ nodes, edges, direction, pan, zoom, dark, onNodeDown }){
  const gridCls = dark
    ? "bg-[radial-gradient(circle_at_1px_1px,#1f2937_1px,transparent_1px)]"
    : "bg-[radial-gradient(circle_at_1px_1px,#e5e7eb_1px,transparent_1px)]";
  return (
    <svg width="100%" height="100%" className={`${gridCls}`} style={{backgroundSize:'16px 16px'}}>
      <defs>
        <filter id="nodeShadow" x="-20%" y="-20%" width="140%" height="140%">
          <feDropShadow dx="0" dy="4" stdDeviation="4" floodOpacity="0.08" />
        </filter>
      </defs>
      <g transform={`translate(${pan.x},${pan.y}) scale(${zoom})`}>
        {edges.map(e=>{
          const a=e.p1, b=e.p2; if(!a||!b) return null;
          const dashed = REL_DASHED.has(e.relation);
          const alert = REL_ALERT.has(e.relation);
          const path = edgePath(a,b,direction);
          const color = alert?"#dc2626": dashed?"#6b7280":"#334155";
          const mid = midpoint(a,b,direction);
          const label = e.percent!=null?`${e.relation} • ${e.percent}%`:e.relation;
          return (
            <g key={e.id}>
              <path d={path} fill="none" stroke={color} strokeWidth={2} strokeDasharray={dashed||alert?"6 3":undefined} />
              <text x={mid.x} y={mid.y-4} textAnchor="middle" fontSize="11" fill={color} stroke={dark?"#0b1020":"#fff"} strokeWidth={3} paintOrder="stroke">{label}</text>
              <text x={mid.x} y={mid.y-4} textAnchor="middle" fontSize="11" fill={color}>{label}</text>
            </g>
          );
        })}
        {nodes.map(n=>{
          const color = COLORS[n.type]||"#64748b";
          const fill = dark? "#0b1220" : "#ffffff";
          return (
            <g key={n.id} transform={`translate(${n.x},${n.y})`} onMouseDown={(e)=> onNodeDown && onNodeDown(e,n.id)} style={{filter:'url(#nodeShadow)', cursor: onNodeDown? 'grab':'default'}}>
              <rect x={0} y={0} width={NODE_W} height={NODE_H} rx={18} ry={18} fill={fill} stroke={color} strokeWidth={2} />
              <rect x={0} y={0} width={NODE_W} height={28} rx={18} ry={18} fill={color} opacity={0.1} />
              <text x={12} y={26} fontSize="14" fontWeight={600} fill={dark?"#e5e7eb":"#0f172a"}>{n.name}</text>
              {n.sub ? <text x={12} y={52} fontSize="11" fill={dark?"#93a1b3":"#475569"}>{n.sub}</text> : null}
              <circle cx={NODE_W-16} cy={16} r={7} fill={color} />
            </g>
          );
        })}
      </g>
    </svg>
  );
});

const ItemsTable = React.memo(function ItemsTable({ rows, columns, onDelete }){
  const slice = Array.isArray(rows) ? (rows.length>200?rows.slice(0,200):rows) : [];
  return (
    <div className="mt-2 max-h-40 overflow-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-slate-500">
            {columns.map((c) => (
              <th key={c.key} className="text-left pr-2 py-1">{c.label}</th>
            ))}
            <th />
          </tr>
        </thead>
        <tbody>
          {slice.map((row) => (
            <tr key={row.id} className="border-t border-slate-200 dark:border-slate-700">
              {columns.map((c) => (
                <td key={c.key} className="pr-2 py-1 truncate">
                  {Array.isArray(row[c.key]) ? row[c.key].join(", ") : (row[c.key] ?? "—")}
                </td>
              ))}
              <td className="text-right py-1">
                <button className={BTN_OUTLINE} onClick={() => onDelete(row.id)}>Delete</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {Array.isArray(rows) && rows.length > slice.length && (
        <div className="text-xs text-slate-500 py-1">Showing first {slice.length} of {rows.length}</div>
      )}
    </div>
  );
}, (a,b)=> a.rows===b.rows && a.columns===b.columns);

// ---------- Main App ----------
export default function App(){
  const [dark, setDark] = useState(false);
  const [present, setPresent] = useState(false);
  const [direction, setDirection] = useState("LR");
  const [vaultName, setVaultName] = useState("New Vault");
  const [tab, setTab] = useState("People");
  const [model, setModel] = useState({ clients:[], trusts:[], entities:[], policies:[], assets:[], registrations:[], relationships:[] });

  // Cloud cfg
  const [cfg, setCfg] = useState(()=>{ try{ const raw=localStorage.getItem(STORAGE_CFG); return raw? { ...DEFAULT_CFG, ...JSON.parse(raw)} : {...DEFAULT_CFG}; }catch{ return {...DEFAULT_CFG}; } });
  const saveCfg = (next)=>{ setCfg(next); try{ localStorage.setItem(STORAGE_CFG, JSON.stringify(next)); }catch{} };
  const [remoteId, setRemoteId] = useState(()=> cfg?.lastId || null);
  const [cloudMsg, setCloudMsg] = useState("");
  const [isSaving, startSaving] = useTransition();

  // Load persisted
  useEffect(()=>{ const s=localStorage.getItem(STORAGE_KEY); if(s){ try{ const j=JSON.parse(s); if(j.model) setModel(j.model); if(j.vaultName) setVaultName(j.vaultName); if(typeof j.dark==='boolean') setDark(j.dark);}catch{} } },[]);

  // Debounced autosave
  const saveTimer = useRef(null);
  useEffect(()=>{ if(saveTimer.current) clearTimeout(saveTimer.current); saveTimer.current=setTimeout(()=>{ try{ localStorage.setItem(STORAGE_KEY, JSON.stringify({ vaultName, model, dark })); }catch{} }, 300); return ()=> clearTimeout(saveTimer.current); },[vaultName, model, dark]);

  // Canvas sizing
  const wrapRef = useRef(null);
  const [size, setSize] = useState({w:800,h:600});
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({x:0,y:0});
  const [posOverride, setPosOverride] = useState({}); // manual node positions from drag
  const panDrag = useRef(null);
  const nodeDrag = useRef(null);

  useEffect(()=>{
    const el = wrapRef.current;
    if(!el) return;
    const ro = new ResizeObserver(()=>{
      const w = el.clientWidth, h = el.clientHeight; setSize(s=> (s.w!==w||s.h!==h?{w,h}:s));
    });
    ro.observe(el);
    return ()=> ro.disconnect();
  },[]);

  const roster = useMemo(()=>buildRoster(model),[model]);
  const edgesRaw = useMemo(()=> model.relationships.map(l=>({ id:l.id, source:l.from_id, target:l.to_id, relation:l.relation, percent:l.percent })), [model.relationships]);
  const { nodes: laidBaseNodes } = useMemo(()=> layout(roster, edgesRaw, size.w, size.h, direction), [roster, edgesRaw, size, direction]);
  const nodes = useMemo(()=> laidBaseNodes.map(n=> posOverride[n.id] ? { ...n, ...posOverride[n.id] } : n), [laidBaseNodes, posOverride]);
  const laidEdges = useMemo(()=>{
    const pos = Object.fromEntries(nodes.map(n=>[n.id,{x:n.x,y:n.y}]));
    return edgesRaw.map(l=> ({ id:l.id, source:l.source, target:l.target, relation:l.relation, percent:l.percent, p1: pos[l.source], p2: pos[l.target] }));
  }, [edgesRaw, nodes]);

  const fit = useCallback(()=>{
    if(nodes.length===0){ setZoom(1); setPan({x:0,y:0}); return; }
    const minX=Math.min(...nodes.map(n=>n.x)), minY=Math.min(...nodes.map(n=>n.y));
    const maxX=Math.max(...nodes.map(n=>n.x+NODE_W)), maxY=Math.max(...nodes.map(n=>n.y+NODE_H));
    const pad=40; const bw=maxX-minX+pad*2, bh=maxY-minY+pad*2; const s=Math.min(size.w/bw,size.h/bh,1);
    const cx=minX+(bw-size.w/s)/2, cy=minY+(bh-size.h/s)/2; setZoom(s); setPan({x:-cx,y:-cy});
  },[nodes,size]);

  // Dragging (optional). App works fine if you never drag.
  const onNodeDown = (e,id)=>{ e.stopPropagation(); e.preventDefault(); nodeDrag.current = { id, lastX: e.clientX, lastY: e.clientY }; };
  const onBgDown=(e)=>{ if(nodeDrag.current) return; panDrag.current={ x:e.clientX, y:e.clientY, panStart:{...pan} }; };
  const onBgMove=(e)=>{ 
    if(nodeDrag.current){
      const nd = nodeDrag.current;
      const dx = (e.clientX - nd.lastX)/zoom;
      const dy = (e.clientY - nd.lastY)/zoom;
      nd.lastX = e.clientX; nd.lastY = e.clientY;
      const id = nd.id;
      setPosOverride(prev=>{
        const src = prev[id] || (()=>{ const base = nodes.find(n=>n.id===id); return base? {x:base.x,y:base.y}:{x:0,y:0}; })();
        return { ...prev, [id]: { x: src.x + dx, y: src.y + dy } };
      });
      return;
    }
    if(!panDrag.current) return; 
    const dx=e.clientX-panDrag.current.x, dy=e.clientY-panDrag.current.y; 
    setPan({ x: panDrag.current.panStart.x + dx/zoom, y: panDrag.current.panStart.y + dy/zoom }); 
  };
  const onBgUp=()=>{ panDrag.current=null; nodeDrag.current=null; };

  // Import/Export
  const fileRef = useRef(null);
  const importJSON = (e)=>{ const f=e.target.files?.[0]; if(!f) return; const rd=new FileReader(); rd.onload=()=>{ try{ const obj=JSON.parse(String(rd.result)); if(obj && obj.version==="trustflow.import.vault.v1"){ const n=obj.nodes||{}; setModel({ clients:n.clients||[], trusts:n.trusts||[], entities:n.entities||[], policies:n.policies||[], assets:n.assets||[], registrations:n.registrations||[], relationships:obj.relationships||[] }); setVaultName(obj.family?.name||"Imported Vault"); } else if(obj && obj.model){ setModel(obj.model); setVaultName(obj.vaultName||"Imported Vault"); } else if(obj && (obj.clients||obj.trusts||obj.entities)){ setModel(obj); } else { throw new Error('Unrecognized JSON'); } }catch{ alert("Invalid JSON"); } }; rd.readAsText(f); e.target.value=""; };
  const exportNative = ()=>{ const a=document.createElement("a"); a.href=URL.createObjectURL(new Blob([JSON.stringify({ vaultName, model, dark },null,2)],{type:"application/json"})); a.download="vault-builder.json"; a.click(); URL.revokeObjectURL(a.href); };
  const exportTrustFlow = ()=>{ const famId=uid(); const now=new Date().toISOString(); const bundle={ version:"trustflow.import.vault.v1", generated_at:now, family:{id:famId,name:vaultName}, nodes:{ clients:model.clients, trusts:model.trusts, entities:model.entities, assets:model.assets, policies:model.policies, registrations:model.registrations }, relationships:model.relationships }; const a=document.createElement("a"); a.href=URL.createObjectURL(new Blob([JSON.stringify(bundle,null,2)],{type:"application/json"})); a.download="trustflow-import.json"; a.click(); URL.revokeObjectURL(a.href); };

  // Quick add form state
  const [f,setF]=useState({});
  const up=(k,v)=> setF(s=>({...s,[k]:v}));
  const reset=()=> setF({});

  const List=(col,cols)=> (
    <ItemsTable rows={model[col]} columns={cols} onDelete={(id)=> setModel(m=>({...m,[col]:m[col].filter(x=>x.id!==id)}))} />
  );

  const SegTabs = () => (
    <div className="inline-flex items-center gap-1 p-1 rounded-2xl border border-slate-200 bg-white/70 shadow-sm dark:bg-slate-900/60 dark:border-slate-700">
      {["People","Trusts","Entities","Policies","Assets","Registrations","Links"].map(t=> (
        <button key={t} className={`${BTN_GHOST} ${tab===t?"bg-sky-600 text-white hover:bg-sky-700":""}`} onClick={()=>setTab(t)} aria-pressed={tab===t}>{t}</button>
      ))}
    </div>
  );

  const Panels = () => {
    if(tab==="People"){
      return (
        <div className="space-y-2">
          <input className={INPUT} placeholder="Name" value={f.pn||""} onChange={e=>up("pn",e.target.value)} />
          <select className={SELECT} value={f.pr||""} onChange={e=>up("pr",e.target.value)}>
            <option value="">Role (optional)</option>
            {['Owner','Insured','Trustee','Beneficiary','Manager','Director','Officer'].map(r=> <option key={r} value={r}>{r}</option>)}
          </select>
          <input className={INPUT} placeholder="Domicile Country" value={f.pd||""} onChange={e=>up("pd",e.target.value)} />
          <button className={BTN_PRIMARY} onClick={()=>{
            if(!f.pn) return alert('Name required');
            setModel(m=>({...m, clients:[...m.clients,{id:uid(),name:f.pn,roles:f.pr?[f.pr]:[],domicile_country:f.pd||undefined}]}));
            reset();
          }}>Add Person</button>
          {List("clients",[{key:"name",label:"Name"},{key:"roles",label:"Roles"},{key:"domicile_country",label:"Domicile"}])}
        </div>
      );
    }
    if(tab==="Trusts"){
      return (
        <div className="space-y-2">
          <input className={INPUT} placeholder="Trust Name" value={f.tn||""} onChange={e=>up("tn",e.target.value)} />
          <select className={SELECT} value={f.tt||"Revocable"} onChange={e=>up("tt",e.target.value)}>
            {['Revocable','Irrevocable','Grantor','Living','Other'].map(x=> <option key={x} value={x}>{x}</option>)}
          </select>
          <input className={INPUT} placeholder="Jurisdiction" value={f.tj||""} onChange={e=>up("tj",e.target.value)} />
          <select className={SELECT} value={f.tg||""} onChange={e=>up("tg",e.target.value)}>
            <option value="">Grantor (Person)</option>
            {model.clients.map(p=> <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <select className={SELECT} multiple value={f.tts||[]} onChange={e=>up("tts",Array.from(e.target.selectedOptions).map(o=>o.value))}>
            {model.clients.map(p=> <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <input className={INPUT} placeholder="Beneficiaries (comma text)" value={f.tb||""} onChange={e=>up("tb",e.target.value)} />
          <input className={INPUT} placeholder="EIN (optional)" value={f.te||""} onChange={e=>up("te",e.target.value)} />
          <button className={BTN_PRIMARY} onClick={()=>{
            if(!f.tn) return alert('Trust name required');
            setModel(m=>({...m, trusts:[...m.trusts,{id:uid(),name:f.tn,type:f.tt||'Revocable',jurisdiction:f.tj,grantor_id:f.tg||undefined,trustee_ids:f.tts||[],beneficiary_text:(f.tb||'').split(',').map(s=>s.trim()).filter(Boolean),ein:f.te||undefined}]}));
            reset();
          }}>Add Trust</button>
          {List("trusts",[{key:"name",label:"Name"},{key:"type",label:"Type"},{key:"jurisdiction",label:"Jurisdiction"}])}
        </div>
      );
    }
    if(tab==="Entities"){
      return (
        <div className="space-y-2">
          <input className={INPUT} placeholder="Entity Name" value={f.en||""} onChange={e=>up("en",e.target.value)} />
          <select className={SELECT} value={f.et||"LLC"} onChange={e=>up("et",e.target.value)}>
            {['LLC','Corp','Partnership','SPV','Foundation','Other'].map(x=> <option key={x} value={x}>{x}</option>)}
          </select>
          <input className={INPUT} placeholder="Jurisdiction" value={f.ej||""} onChange={e=>up("ej",e.target.value)} />
          <input className={INPUT} placeholder="EIN (optional)" value={f.ee||""} onChange={e=>up("ee",e.target.value)} />
          <button className={BTN_PRIMARY} onClick={()=>{
            if(!f.en) return alert('Entity name required');
            setModel(m=>({...m, entities:[...m.entities,{id:uid(),name:f.en,type:f.et||'LLC',jurisdiction:f.ej,ein:f.ee||undefined}]}));
            reset();
          }}>Add Entity</button>
          {List("entities",[{key:"name",label:"Name"},{key:"type",label:"Type"},{key:"jurisdiction",label:"Jurisdiction"}])}
        </div>
      );
    }
    if(tab==="Policies"){
      return (
        <div className="space-y-2">
          <input className={INPUT} placeholder="Policy Name" value={f.pn2||""} onChange={e=>up("pn2",e.target.value)} />
          <select className={SELECT} value={f.pt||"IUL"} onChange={e=>up("pt",e.target.value)}>
            {['IUL','WL','Term','Other'].map(x=> <option key={x} value={x}>{x}</option>)}
          </select>
          <select className={SELECT} value={f.po||""} onChange={e=>up("po",e.target.value)}>
            <option value="">Owner (Person/Trust/Entity)</option>
            {[...model.clients,...model.trusts,...model.entities].map(o=> <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
          <select className={SELECT} value={f.pi||""} onChange={e=>up("pi",e.target.value)}>
            <option value="">Insured (Person)</option>
            {model.clients.map(p=> <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <select className={SELECT} multiple value={f.pb||[]} onChange={e=>up("pb",Array.from(e.target.selectedOptions).map(o=>o.value))}>
            {[...model.clients,...model.trusts].map(b=> <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
          <div className="grid grid-cols-2 gap-2">
            <input className={INPUT} placeholder="Face Amount" type="number" value={f.pf||""} onChange={e=>up("pf",e.target.value)} />
            <input className={INPUT} placeholder="Cash Value (optional)" type="number" value={f.pcv||""} onChange={e=>up("pcv",e.target.value)} />
          </div>
          <select className={SELECT} value={f.pca||""} onChange={e=>up("pca",e.target.value)}>
            <option value="">Collateral Assignment To</option>
            {[...model.entities,...model.clients,...model.trusts].map(c=> <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <button className={BTN_PRIMARY} onClick={()=>{
            if(!f.pn2||!f.po||!f.pi) return alert('Name, Owner, Insured required');
            setModel(m=>({...m, policies:[...m.policies,{id:uid(),name:f.pn2,type:f.pt||'IUL',owner_id:f.po,insured_person_id:f.pi,beneficiary_ids:f.pb||[],face_amount:f.pf?Number(f.pf):undefined,cash_value:f.pcv?Number(f.pcv):undefined,collateral_assignment_to_id:f.pca||undefined}]}));
            reset();
          }}>Add Policy</button>
          {List("policies",[{key:"name",label:"Name"},{key:"type",label:"Type"},{key:"face_amount",label:"Face"}])}
        </div>
      );
    }
    if(tab==="Assets"){
      return (
        <div className="space-y-2">
          <input className={INPUT} placeholder="Asset Name" value={f.an||""} onChange={e=>up("an",e.target.value)} />
          <select className={SELECT} value={f.at||"RealEstate"} onChange={e=>up("at",e.target.value)}>
            {['RealEstate','BankAccount','Brokerage','OperatingBiz','IP','Vehicle','Crypto','Other'].map(x=> <option key={x} value={x}>{x}</option>)}
          </select>
          <select className={SELECT} value={f.ah||""} onChange={e=>up("ah",e.target.value)}>
            <option value="">Title Holder</option>
            {[...model.clients,...model.trusts,...model.entities].map(o=> <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
          <input className={INPUT} placeholder="Location" value={f.al||""} onChange={e=>up("al",e.target.value)} />
          <input className={INPUT} placeholder="Value (optional)" type="number" value={f.av||""} onChange={e=>up("av",e.target.value)} />
          <select className={SELECT} value={f.ap||""} onChange={e=>up("ap",e.target.value)}>
            <option value="">Pledged To (optional)</option>
            {[...model.entities,...model.clients,...model.trusts].map(c=> <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <button className={BTN_PRIMARY} onClick={()=>{
            if(!f.an||!f.ah) return alert('Name and Title Holder required');
            setModel(m=>({...m, assets:[...m.assets,{id:uid(),name:f.an,type:f.at||'RealEstate',title_holder_id:f.ah,location:f.al||undefined,value:f.av?Number(f.av):undefined,pledged_to_id:f.ap||undefined}]}));
            reset();
          }}>Add Asset</button>
          {List("assets",[{key:"name",label:"Name"},{key:"type",label:"Type"},{key:"location",label:"Location"}])}
        </div>
      );
    }
    if(tab==="Registrations"){
      return (
        <div className="space-y-2">
          <input className={INPUT} placeholder="Name (e.g., EIN)" value={f.rn||""} onChange={e=>up("rn",e.target.value)} />
          <select className={SELECT} value={f.rt||"EIN"} onChange={e=>up("rt",e.target.value)}>
            {['EIN','SalesTax','DBA','License','Other'].map(x=> <option key={x} value={x}>{x}</option>)}
          </select>
          <select className={SELECT} value={f.rh||""} onChange={e=>up("rh",e.target.value)}>
            <option value="">Holder</option>
            {[...model.entities,...model.trusts,...model.clients].map(o=> <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
          <input className={INPUT} placeholder="ID Number (optional)" value={f.rnum||""} onChange={e=>up("rnum",e.target.value)} />
          <input className={INPUT} placeholder="Jurisdiction" value={f.rj||""} onChange={e=>up("rj",e.target.value)} />
          <button className={BTN_PRIMARY} onClick={()=>{
            if(!f.rn||!f.rh) return alert('Name and Holder required');
            setModel(m=>({...m, registrations:[...m.registrations,{id:uid(),name:f.rn,type:f.rt||'EIN',holder_id:f.rh,id_number:f.rnum||undefined,jurisdiction:f.rj||undefined}]}));
            reset();
          }}>Add Registration</button>
          {List("registrations",[{key:"name",label:"Name"},{key:"type",label:"Type"},{key:"jurisdiction",label:"Jurisdiction"}])}
        </div>
      );
    }
    // Links
    return (
      <div className="space-y-2">
        <select className={SELECT} value={f.lf||""} onChange={e=>up("lf",e.target.value)}>
          <option value="">From (source)</option>
          {[...model.clients,...model.trusts,...model.entities,...model.policies,...model.assets,...model.registrations].map(o=> <option key={o.id} value={o.id}>{o.name}</option>)}
        </select>
        <select className={SELECT} value={f.lt||""} onChange={e=>up("lt",e.target.value)}>
          <option value="">To (target)</option>
          {[...model.clients,...model.trusts,...model.entities,...model.policies,...model.assets,...model.registrations].map(o=> <option key={o.id} value={o.id}>{o.name}</option>)}
        </select>
        <select className={SELECT} value={f.lr||"Owns"} onChange={e=>up("lr",e.target.value)}>
          {['Owns','OwnerOf','ParentOf','ChildOf','DependsOn','Controls','Manages','TrusteeOf','BeneficiaryOf','InsuredOn','PledgedTo','CollateralAssignmentTo','GrantorOf'].map(x=> <option key={x} value={x}>{x}</option>)}
        </select>
        <input className={INPUT} placeholder="Percent (optional)" type="number" value={f.lp||""} onChange={e=>up("lp",e.target.value)} />
        <button className={BTN_PRIMARY} onClick={()=>{
          if(!f.lf||!f.lt) return alert('From and To required');
          setModel(m=>({...m, relationships:[...m.relationships,{id:uid(),from_id:f.lf,to_id:f.lt,relation:f.lr||'Owns',percent:f.lp?Number(f.lp):undefined}]}));
          reset();
        }}>Add Link</button>
        <div className="max-h-40 overflow-auto border rounded-xl border-slate-200 dark:border-slate-700">
          <div className="text-xs px-2 py-1 bg-slate-50 dark:bg-slate-800 rounded-t-xl">Links</div>
          {model.relationships.map(l=> (
            <div key={l.id} className="text-sm px-2 py-1 border-t border-slate-200 dark:border-slate-700 flex justify-between">
              <div>{l.from_id} → {l.to_id} <span className="opacity-70">{` ${l.relation}${l.percent!=null?` ${l.percent}%`:''}`}</span></div>
              <button className={BTN_OUTLINE} onClick={()=> setModel(m=>({...m, relationships:m.relationships.filter(x=>x.id!==l.id)}))}>Delete</button>
            </div>
          ))}
        </div>
      </div>
    );
  };

  // Supabase — manual save/load (keeps typing smooth)
  const saveToSupabase = ()=>{
    const url=cfg.url, key=cfg.key, table=cfg.table||'vaults';
    if(!url||!key){ setCloudMsg('Set URL & anon key first'); return; }
    startSaving(async ()=>{
      setCloudMsg('Saving…');
      try{
        const body = { id: remoteId || undefined, name: vaultName, model };
        const res = await fetch(`${url}/rest/v1/${table}`, {
          method: 'POST',
          headers: { 'Content-Type':'application/json', 'apikey': key, 'Authorization': `Bearer ${key}`, 'Prefer':'return=representation,resolution=merge-duplicates' },
          body: JSON.stringify(body)
        });
        let json = null; try{ json = await res.json(); }catch{}
        if(!res.ok) throw new Error(json ? JSON.stringify(json) : `HTTP ${res.status}`);
        const row = Array.isArray(json)? json[0] : json;
        const id = row?.id || remoteId;
        setRemoteId(id); saveCfg({ ...cfg, lastId:id }); setCloudMsg(`Saved ✓ id=${id||'(server assigned)'}`);
      }catch(err){ setCloudMsg(`Save failed: ${String(err && (err.message||err))}`); }
    });
  };

  const loadFromSupabase = async()=>{
    const url=cfg.url, key=cfg.key, table=cfg.table||'vaults';
    if(!url||!key||!remoteId){ setCloudMsg('Need URL, key, and Record ID'); return; }
    setCloudMsg('Loading…');
    try{
      const res = await fetch(`${url}/rest/v1/${table}?id=eq.${encodeURIComponent(remoteId)}&select=*`, { headers: { 'apikey': key, 'Authorization': `Bearer ${key}` } });
      let json=null; try{ json = await res.json(); }catch{}
      if(!res.ok) throw new Error(json ? JSON.stringify(json) : `HTTP ${res.status}`);
      const row = Array.isArray(json)? json[0] : json; if(!row) throw new Error('Not found');
      setVaultName(row.name||'Loaded Vault'); if(row.model) setModel(row.model); setCloudMsg('Loaded ✓');
    }catch(err){ setCloudMsg(`Load failed: ${String(err && (err.message||err))}`); }
  };

  // ---------- Render ----------
  return (
    <div className={`${dark?"dark":""} h-full w-full`}>
      <div className="h-full w-full bg-gradient-to-b from-slate-50 to-slate-100 dark:from-slate-950 dark:to-slate-900 rounded-2xl border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-100">
        {/* Header */}
        <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-slate-200 dark:border-slate-700 bg-white/70 dark:bg-slate-900/70 backdrop-blur rounded-t-2xl">
          <div className="flex items-center gap-3">
            <div className="inline-flex items-center justify-center w-9 h-9 rounded-xl bg-sky-600 text-white shadow-sm">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none"><path d="M12 3l7 4v7l-7 4-7-4V7l7-4z" stroke="currentColor" strokeWidth="1.5"/></svg>
            </div>
            <div className="flex items-center gap-2">
              <input className={`${INPUT} w-56`} value={vaultName} onChange={e=>setVaultName(e.target.value)} />
              <span className="text-slate-500">Vault Builder</span>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button className={BTN_OUTLINE} onClick={()=>{ setVaultName('New Vault'); setModel({ clients:[], trusts:[], entities:[], policies:[], assets:[], registrations:[], relationships:[] }); setZoom(1); setPan({x:0,y:0}); setPosOverride({}); }}>New</button>
            <button className={BTN_OUTLINE} onClick={()=>{ const wm={id:uid(),name:'William Mendez',roles:['Owner','Insured'],domicile_country:'US'}; const am={id:uid(),name:'Ana Mendez',roles:['Beneficiary'],domicile_country:'US'}; const trust={id:uid(),name:'WM Trust',type:'Revocable',jurisdiction:'Florida',grantor_id:wm.id,trustee_ids:[wm.id,am.id],beneficiary_text:['Children']}; const corp={id:uid(),name:'Delaware Corp',type:'Corp',jurisdiction:'Delaware'}; const llc={id:uid(),name:'Esoteric Holdings LLC',type:'LLC',jurisdiction:'Florida'}; const pol={id:uid(),name:'IUL-1',type:'IUL',owner_id:trust.id,insured_person_id:wm.id,beneficiary_ids:[am.id],face_amount:2000000,collateral_assignment_to_id:llc.id}; const home={id:uid(),name:'Primary Home',type:'RealEstate',title_holder_id:trust.id,location:'Miami, FL',value:1200000}; setVaultName('Mendez Family Vault'); setModel({ clients:[wm,am], trusts:[trust], entities:[corp,llc], policies:[pol], assets:[home], registrations:[], relationships:[ {id:uid(),from_id:wm.id,to_id:trust.id,relation:'GrantorOf'}, {id:uid(),from_id:wm.id,to_id:trust.id,relation:'TrusteeOf'}, {id:uid(),from_id:am.id,to_id:trust.id,relation:'TrusteeOf'}, {id:uid(),from_id:trust.id,to_id:corp.id,relation:'Owns',percent:100}, {id:uid(),from_id:corp.id,to_id:llc.id,relation:'Owns',percent:100}, {id:uid(),from_id:trust.id,to_id:home.id,relation:'OwnerOf'}, {id:uid(),from_id:trust.id,to_id:pol.id,relation:'OwnerOf'}, {id:uid(),from_id:wm.id,to_id:pol.id,relation:'InsuredOn'}, {id:uid(),from_id:am.id,to_id:pol.id,relation:'BeneficiaryOf'}, {id:uid(),from_id:pol.id,to_id:llc.id,relation:'CollateralAssignmentTo'} ] }); }}>Load Sample</button>
            <button className={BTN_OUTLINE} onClick={()=>fileRef.current?.click()}>Import</button>
            <input ref={fileRef} type="file" className="hidden" accept="application/json" onChange={importJSON} />
            <button className={BTN_OUTLINE} onClick={exportNative}>Export</button>
            <button className={BTN_OUTLINE} onClick={exportTrustFlow}>TrustFlow</button>
            <div className="h-6 w-px bg-slate-200 dark:bg-slate-700 mx-1"/>
            <button className={BTN_OUTLINE} onClick={()=>setDirection(d=> d==='TB'?'LR':'TB')}>Layout: {direction}</button>
            <button className={BTN_OUTLINE} onClick={fit}>Fit</button>
            <button className={BTN_OUTLINE} onClick={()=> setPosOverride({})}>Reset Layout</button>
            <div className="h-6 w-px bg-slate-200 dark:bg-slate-700 mx-1"/>
            <button className={BTN_OUTLINE} onClick={()=>setDark(v=>!v)} aria-pressed={dark}>{dark?'Light':'Dark'}</button>
            <button className={`${present?BTN_PRIMARY:BTN_OUTLINE}`} onClick={()=>setPresent(p=>!p)}>{present?'Exit Present':'Present'}</button>
          </div>
        </div>

        {/* Body grid: left panel, right canvas top, cloud bottom */}
        <div className="grid md:grid-cols-12 md:grid-rows-[minmax(0,1fr)_auto] h-[78vh] gap-0">
          {!present && (
            <div className="md:col-span-3 md:row-span-2 p-3 space-y-3 border-r border-slate-200 dark:border-slate-700 overflow-auto">
              <div className={CARD}>
                <div className="mb-2 text-xs uppercase tracking-wider text-slate-500">Builder</div>
                <SegTabs />
              </div>
              <div className={CARD}><Panels /></div>
            </div>
          )}

          {/* Canvas */}
          <div className={`col-span-12 ${present?"md:col-span-12 md:row-span-2":"md:col-span-9 md:row-start-1 md:row-end-2"} relative`}>
            <div ref={wrapRef} className="h-full w-full" onMouseDown={onBgDown} onMouseMove={onBgMove} onMouseUp={onBgUp} onMouseLeave={onBgUp}>
              <FlowCanvas nodes={nodes} edges={laidEdges} direction={direction} pan={pan} zoom={zoom} dark={dark} onNodeDown={onNodeDown} />
            </div>
            <div className="absolute top-3 right-3 hidden md:block">
              <div className={`${CARD} px-3 py-2 text-xs`}>
                <div className="font-semibold text-sm mb-1">Legend</div>
                <div className="grid grid-cols-2 gap-x-4 gap-y-1">
                  {Object.entries(COLORS).map(([k,v])=> (
                    <div key={k} className="flex items-center gap-2"><span className="inline-block w-3 h-3 rounded-full" style={{background:v}}/> {k}</div>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* Cloud panel (to the right of sidebar) */}
          {!present && (
            <div className="hidden md:block md:col-span-9 md:row-start-2 md:row-end-3 p-3 border-t border-slate-200 dark:border-slate-700">
              <div className={CARD}>
                <div className="flex items-center justify-between">
                  <div className="text-sm font-semibold">Cloud Sync (Supabase)</div>
                  <div className="text-xs text-slate-500">Manual save only (keeps typing smooth)</div>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-4 gap-2 mt-2">
                  <input className={INPUT} placeholder="Supabase URL (https://YOUR-PROJECT.supabase.co)" value={cfg.url||""} onChange={(e)=> saveCfg({ ...cfg, url: e.target.value })} />
                  <input className={INPUT} placeholder="Anon Key" value={cfg.key||""} onChange={(e)=> saveCfg({ ...cfg, key: e.target.value })} />
                  <input className={INPUT} placeholder="Table (default: vaults)" value={cfg.table||""} onChange={(e)=> saveCfg({ ...cfg, table: e.target.value })} />
                  <input className={INPUT} placeholder="Record ID (optional)" value={remoteId||""} onChange={(e)=> setRemoteId(e.target.value||null)} />
                </div>
                <div className="flex flex-wrap gap-2 mt-2">
                  <button className={BTN_PRIMARY} disabled={isSaving} onClick={saveToSupabase}>Save → Supabase</button>
                  <button className={BTN_OUTLINE} onClick={loadFromSupabase}>Load ← Supabase</button>
                  <button className={BTN_OUTLINE} onClick={()=>{ setCloudMsg(''); saveCfg({ ...cfg, lastId: null }); setRemoteId(null); }}>Clear Record</button>
                  {cloudMsg && <div className="text-sm text-slate-600 dark:text-slate-300 py-1">{cloudMsg}</div>}
                </div>
                <div className="text-xs text-slate-500 mt-1">Setup: Create a table <code>vaults</code> with columns: <code>id uuid primary key default gen_random_uuid()</code>, <code>name text</code>, <code>model jsonb</code>, <code>created_at timestamp default now()</code>. Enable RLS with anon read/write policies for your org. Avoid using a service role key in the browser.</div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
