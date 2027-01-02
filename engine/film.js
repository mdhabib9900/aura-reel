import{Film,load}from"./gl.js";
try{
const Q=new URLSearchParams(location.search),W=+Q.get("w"),H=+Q.get("h");
if(!document.createElement("canvas").getContext("webgl2"))throw Error("WebGL2 is not available in this browser. Use 32-bit Chrome 109 with hardware or SwiftShader WebGL enabled.");
await load(await(await fetch("/bake/list.json")).json());const F=new Film(W,H);
const gl=F.r.getContext();const ext=gl.getExtension("WEBGL_debug_renderer_info");
window.glInfo=ext?{renderer:gl.getParameter(ext.UNMASKED_RENDERER_WEBGL),vendor:gl.getParameter(ext.UNMASKED_VENDOR_WEBGL),webgl2:true,floatTargets:!!gl.getExtension("EXT_color_buffer_float")}:{webgl2:true,floatTargets:!!gl.getExtension("EXT_color_buffer_float")};
if(!window.glInfo.floatTargets)console.log("! EXT_color_buffer_float unavailable; bloom may be reduced by the GPU driver");
const{build}=await import(Q.get("m")||"./starter.js");
const D=await build(F);const GD=Q.get("ng")?{}:(await import("./grade.js").catch(()=>({}))).default??{};F.grade=(t,s)=>{const L=GD[s.t0.toFixed(2)];if(!L)return null;let i=0;while(i<L.length-1&&L[i+1][0]<=t)i++;const a=L[i],b=L[Math.min(i+1,L.length-1)],u=b===a?0:Math.min(1,Math.max(0,(t-a[0])/(b[0]-a[0])));return a.slice(1).map((v,k)=>v+(b[k+1]-v)*u)};
window.shot=async(t,url)=>{const s=D.shots.find(s=>t+.002>=s.t0&&t+.002<s.t1)??D.shots.at(-1);F.overlay=D.overlay;D.enter(s,t);const N=s.N;s.N=Math.max(6,Math.round((N??32)*+Q.get("q")));F.frame(t,s);s.N=N;const r=await fetch(url,{method:"POST",body:F.pixels()});if(!r.ok)throw Error("frame transfer failed: HTTP "+r.status)};
window.ready=true;
}catch(e){window.glError=String(e.stack||e).slice(0,1200);console.error("FILM INIT ERROR",e);}
