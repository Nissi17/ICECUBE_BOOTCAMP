// Mobile menu
const b=document.querySelector(".burger"),nav=document.querySelector("nav");
b.addEventListener("click",()=>{const o=nav.classList.toggle("open");b.setAttribute("aria-expanded",o)});
// Hero chart: the data workflow, raw to insight
const bars=document.querySelector(".bars");
if(bars){const steps=[
["Raw",30,"#ff6b6b","Raw data arrives messy: errors, invalid records and odd formats."],
["Clean",52,"#ffc53d","Cleaning in Excel and Power Query: fix errors, remove invalid records."],
["Transform",68,"#2dd4bf","Standardize fields and convert epoch-millisecond timestamps to readable dates."],
["EDA",84,"#9a8cff","Exploratory analysis reveals patterns and trends."],
["Insight",100,"#ff8fb1","Interactive Power BI dashboards turn findings into decisions."]];
const tip=document.getElementById("tip");
steps.forEach(([n,h,c,t])=>{const d=document.createElement("div");d.className="bar";d.tabIndex=0;
d.innerHTML=`<i style="background:${c}"></i><span>${n}</span>`;
const show=()=>tip.textContent=n+": "+t;d.addEventListener("mouseenter",show);d.addEventListener("focus",show);d.addEventListener("click",show);
bars.appendChild(d);setTimeout(()=>d.querySelector("i").style.height=h+"%",250+steps.findIndex(s=>s[0]==n)*180)});}
// Skills filter
document.querySelectorAll(".filters button").forEach(btn=>btn.addEventListener("click",()=>{
document.querySelectorAll(".filters button").forEach(x=>x.classList.remove("on"));btn.classList.add("on");
const f=btn.dataset.f;document.querySelectorAll(".chips:not(#pc) .chip").forEach(c=>c.classList.toggle("off",f!=="all"&&!c.classList.contains(f)))}));
// Experience accordion
document.querySelectorAll(".jh").forEach(h=>h.addEventListener("click",()=>h.parentElement.classList.toggle("open")));
// Contact form opens the visitor's email app
const cf=document.getElementById("cf");
if(cf)cf.addEventListener("submit",e=>{e.preventDefault();const d=new FormData(cf);
const body=encodeURIComponent(d.get("m")+"\n\nFrom: "+d.get("n")+" ("+d.get("e")+")");
location.href="mailto:nissi200527@gmail.com?subject="+encodeURIComponent("Portfolio message from "+d.get("n"))+"&body="+body;
document.getElementById("ok").hidden=false});
// Skills layer stack: selecting a layer lights it and every layer below it
const layers=document.querySelectorAll(".layer");
if(layers.length){const D=[
{t:"Foundation",d:"Real-world data is messy, so everything starts here: fixing errors, removing invalid records and standardizing formats.",s:[[4,"skills"],[2,"tools"],[2,"workflow stages"]],c:["Excel","Power Query","Data Cleaning","Data Transformation"],k:"teal"},
{t:"Analysis",d:"With clean data, I look for patterns, trends and meaning through exploratory data analysis. Includes the Foundation layer.",s:[[6,"skills"],[2,"tools"],[3,"workflow stages"]],c:["Exploratory Data Analysis","Data Analysis"],k:"amber"},
{t:"Insight",d:"Findings become interactive Power BI dashboards that people can read and act on. Includes the Foundation and Analysis layers.",s:[[9,"skills"],[3,"tools"],[5,"workflow stages"]],c:["Microsoft Power BI","Data Visualization","Generative AI"],k:"coral"}];
const set=i=>{layers.forEach(l=>{const n=+l.dataset.i;l.classList.toggle("lit",n<=i);l.classList.toggle("sel",n===i);l.setAttribute("aria-selected",n===i)});
const x=D[i];pt.textContent=x.t;pd.textContent=x.d;
ps.innerHTML=x.s.map(([n,l])=>`<li><b>${n}</b><span>${l}</span></li>`).join("");
pc.innerHTML=D.slice(0,i+1).flatMap(y=>y.c.map(c=>`<li class="chip ${y.k}">${c}</li>`)).join("")};
layers.forEach(l=>l.addEventListener("click",()=>set(+l.dataset.i)));set(0);}