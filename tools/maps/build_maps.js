// Turns proposal configs into game map data (one JS object literal per map).
// Positions: plate carree x=(lon-lon0)*c*K+pad, y=(lat1-lat)*K+pad. Lengths from distance.
// Bends chosen with the same safety rules as the Europe maps. Land/borders: Natural Earth 10m.
// Usage (from tools/maps): npm i world-atlas@2.0.2 topojson-client@3.1.0
//   node build_maps.js out.js '[["aegean","aegean.json",{name,about,trains,tix,deck,longs}],...]'
// then paste the output into MAP_SRC in index.html. See maps.json for the exact arguments used.
const fs=require('fs'),outFile=process.argv[2];
const topo=require('topojson-client');
const L=require('world-atlas/land-10m.json'),Cn=require('world-atlas/countries-10m.json');
const land=topo.feature(L,L.objects.land),borders=topo.mesh(Cn,Cn.objects.countries,(a,b)=>a!==b);
const NB='\u00a0',nm=n=>n.replace(/_/g,NB);
function dp(pts,tol){if(pts.length<3)return pts;const keep=new Uint8Array(pts.length);keep[0]=keep[pts.length-1]=1;const st=[[0,pts.length-1]];while(st.length){const[a,b]=st.pop();let md=0,mi=-1;const[ax,ay]=pts[a],[bx,by]=pts[b],dx=bx-ax,dy=by-ay,Ln=Math.hypot(dx,dy);for(let i=a+1;i<b;i++){const d=Ln?Math.abs((pts[i][0]-ax)*dy-(pts[i][1]-ay)*dx)/Ln:Math.hypot(pts[i][0]-ax,pts[i][1]-ay);if(d>md){md=d;mi=i}}if(md>tol){keep[mi]=1;st.push([a,mi],[mi,b])}}return pts.filter((_,i)=>keep[i])}
function clip(r,[x0,y0,x1,y1]){const E=[[p=>p[0]>=x0,(a,b)=>[x0,a[1]+(x0-a[0])/(b[0]-a[0])*(b[1]-a[1])]],[p=>p[0]<=x1,(a,b)=>[x1,a[1]+(x1-a[0])/(b[0]-a[0])*(b[1]-a[1])]],[p=>p[1]>=y0,(a,b)=>[a[0]+(y0-a[1])/(b[1]-a[1])*(b[0]-a[0]),y0]],[p=>p[1]<=y1,(a,b)=>[a[0]+(y1-a[1])/(b[1]-a[1])*(b[0]-a[0]),y1]]];for(const[ins,cut]of E){const o=[];for(let i=0;i<r.length;i++){const a=r[i],b=r[(i+1)%r.length];if(ins(a)){o.push(a);if(!ins(b))o.push(cut(a,b))}else if(ins(b))o.push(cut(a,b))}r=o;if(!r.length)break}return r}
const f1=v=>Math.round(v*10)/10,pathOf=rings=>rings.map(r=>'M'+r.map(p=>f1(p[0])+' '+f1(p[1])).join(' ')+'Z').join('').replace(/ -/g,'-');
const curve=(A,B,bend,n=30)=>{const d=Math.hypot(B[0]-A[0],B[1]-A[1]),k=2*bend/100*d,cx=(A[0]+B[0])/2-(B[1]-A[1])/d*k,cy=(A[1]+B[1])/2+(B[0]-A[0])/d*k,p=[];for(let i=0;i<=n;i++){const t=i/n,u=1-t;p.push([u*u*A[0]+2*u*t*cx+t*t*B[0],u*u*A[1]+2*u*t*cy+t*t*B[1]])}return p};
const cross=(p,q,r,s)=>{const o=(a,b,c)=>(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);const d1=o(p,q,r),d2=o(p,q,s),d3=o(r,s,p),d4=o(r,s,q);return d1*d2<0&&d3*d4<0};
const hash=s=>{let h=7;for(const ch of s)h=(h*31+ch.charCodeAt(0))%1000003;return h%100};
const out=[];
for(const [key,file,extra] of JSON.parse(process.argv[3])){
 const cfg=JSON.parse(fs.readFileSync(file,'utf8')),pad=8,c=Math.cos((cfg.lat[0]+cfg.lat[1])/2*Math.PI/180),K=cfg.K,lon0=cfg.lon[0],lat1=cfg.lat[1];
 const pr=([lo,la])=>[(lo-lon0)*c*K+pad,(lat1-la)*K+pad];const W=Math.round((cfg.lon[1]-lon0)*c*K+2*pad),H=Math.round((lat1-cfg.lat[0])*K+2*pad);
 const C={};for(const k in cfg.cities){const p=pr(cfg.cities[k]);C[nm(k)]=[Math.round(p[0]),Math.round(p[1])]}
 const R=cfg.routes.split('|').map(x=>{const t=x.trim().split(' ').map(nm);const d=Math.hypot(C[t[0]][0]-C[t[1]][0],C[t[0]][1]-C[t[1]][1]);return{a:t[0],b:t[1],c:t[2],f:t.slice(3),len:Math.max(1,Math.min(cfg.max||8,Math.round((d-15)/cfg.fac))),bend:0}});
 // bends: only where safe (no crossing, >=13 units from other cities, clear of their labels)
 const pk=r=>[r.a,r.b].sort().join('|'),groups={};R.forEach(r=>(groups[pk(r)]=groups[pk(r)]||[]).push(r));
 const box=n=>{const[x,y]=C[n],w=n.length*4.7;return[x-w/2-1,y-17,x+w/2+1,y-4]},inBox=(p,b)=>p[0]>b[0]&&p[0]<b[2]&&p[1]>b[1]&&p[1]<b[3];
 const poly=g=>curve(C[g[0].a],C[g[0].b],g[0].bend,16);
 function score(g,bend){const r=g[0],p=curve(C[r.a],C[r.b],bend);let clr=1e9;for(let i=3;i<p.length-3;i++)for(const n in C){if(n===r.a||n===r.b)continue;clr=Math.min(clr,Math.hypot(p[i][0]-C[n][0],p[i][1]-C[n][1]));if(inBox(p[i],box(n)))return null}if(clr<13)return null;
  const pp=curve(C[r.a],C[r.b],bend,16);for(const k in groups){if(k===pk(r))continue;const h=groups[k][0];if(h.a===r.a||h.a===r.b||h.b===r.a||h.b===r.b)continue;const q=poly(groups[k]);for(let i=0;i<pp.length-1;i++)for(let j=0;j<q.length-1;j++)if(cross(pp[i],pp[i+1],q[j],q[j+1]))return null}return clr}
 let curved=0;for(let pass=0;pass<2;pass++)for(const k in groups){const g=groups[k],r=g[0];if(r.len<3||r.bend||hash(k)>=40)continue;const cand=[9,-9].map(b=>({b,sc:score(g,b)})).filter(x=>x.sc!==null).sort((x,y)=>y.sc-x.sc)[0];if(cand){g.forEach(x=>x.bend=cand.b);curved++}}
 // background: relief placement, plain land, borders, mountains
 const M=300,BX=[-M,-M,W+M,H+M],inb=([lo,la])=>lo>cfg.lon[0]-4&&lo<cfg.lon[1]+4&&la>cfg.lat[0]-4&&la<cfg.lat[1]+4,tol=cfg.relief?0.8:0.5;
 let land_='';if(!cfg.relief){const rings=[];for(const pg of land.features[0].geometry.coordinates)for(const ring of pg){if(!ring.some(inb))continue;let r=clip(ring.map(pr),BX);if(r.length<3)continue;r=dp([...r,r[0]],tol).slice(0,-1);if(r.length>=3)rings.push(r)}land_=pathOf(rings)}
 let bord='';if(!cfg.noBorders){const segs=[];for(const line of borders.coordinates){let cur=[];const fl=()=>{if(cur.length>1)segs.push(dp(cur,0.8));cur=[]};for(const p of line){const q=pr(p);if(inb(p)&&q[0]>BX[0]&&q[0]<BX[2]&&q[1]>BX[1]&&q[1]<BX[3])cur.push(q);else fl()}fl()}bord=segs.map(s=>'M'+s.map(p=>f1(p[0])+' '+f1(p[1])).join(' ')).join('').replace(/ -/g,'-')}
 const rbox=[(-24-lon0)*c*K+pad,(lat1-66)*K+pad,80*c*K,35*K].map(f1);
 const labels=(cfg.labels||[]).map(([t,lo,la,sz])=>{const[x,y]=pr([lo,la]);return[t,Math.round(x),Math.round(y),sz]});
 const mtn=(cfg.mountains||[]).map(([n,lo,la,r])=>{const[x,y]=pr([lo,la]);return[n,Math.round(x),Math.round(y),Math.round(r*K*c*1.4),Math.round(r*K)]});
 const hist={};R.forEach(r=>hist[r.len]=(hist[r.len]||0)+1);
 console.error(key,'cities',Object.keys(C).length,'routes',R.length,'trains',R.reduce((s,r)=>s+r.len,0),'lengths',JSON.stringify(hist),'curved',curved,'vb',W,H,'land',land_.length,'bord',bord.length);
 const routes=R.map(r=>[r.a,r.b,r.len,r.c,...r.f,...(r.bend?['~'+r.bend]:[])].join(' ')).join('|');
 out.push(` ${key}:{name:${JSON.stringify(extra.name)},about:${JSON.stringify(extra.about)},cities:{${Object.entries(C).map(([n,[x,y]])=>JSON.stringify(n)+':['+x+','+y+']').join(',')}},routes:\`${routes}\`,vb:[0,0,${W},${H}],trains:${JSON.stringify(extra.trains)},tix:${JSON.stringify(extra.tix)},deck:${extra.deck},longs:${extra.longs},relief:${!!cfg.relief},rbox:${JSON.stringify(rbox)},land:${JSON.stringify(land_)},bord:${JSON.stringify(bord)},mtn:${JSON.stringify(mtn)}${labels.length?',labels:'+JSON.stringify(labels):''}${cfg.sepia?',sepia:true':''}}`);}
fs.writeFileSync(outFile,out.join(',\n'));
