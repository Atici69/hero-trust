const button=document.querySelector(".menu");const links=document.querySelector(".navlinks");button?.addEventListener("click",()=>{const opened=links.classList.toggle("open");button.setAttribute("aria-expanded",String(opened))});links?.querySelectorAll("a").forEach(a=>a.addEventListener("click",()=>{links.classList.remove("open");button?.setAttribute("aria-expanded","false")}));

const slides=[...document.querySelectorAll(".home-slider .slide")];
if(slides.length){
 const dots=[...document.querySelectorAll("[data-slide-to]")];
 const status=document.querySelector(".slider-status");
 const prev=document.querySelector("[data-slide-prev]");
 const next=document.querySelector("[data-slide-next]");
 const slider=document.querySelector(".home-slider");
 let current=0;
 let timer=null;
 const show=(index)=>{
  current=(index+slides.length)%slides.length;
  slides.forEach((slide,i)=>{const active=i===current;slide.classList.toggle("is-active",active);slide.setAttribute("aria-hidden",String(!active));});
  dots.forEach((dot,i)=>{const active=i===current;dot.classList.toggle("is-active",active);if(active)dot.setAttribute("aria-current","true");else dot.removeAttribute("aria-current");});
  if(status)status.textContent=String(current+1).padStart(2,"0")+" / "+String(slides.length).padStart(2,"0");
 };
 const stop=()=>{if(timer){window.clearInterval(timer);timer=null;}};
 const start=()=>{stop();if(!window.matchMedia("(prefers-reduced-motion: reduce)").matches)timer=window.setInterval(()=>show(current+1),6500);};
 prev?.addEventListener("click",()=>{show(current-1);start();});
 next?.addEventListener("click",()=>{show(current+1);start();});
 dots.forEach((dot)=>dot.addEventListener("click",()=>{show(Number(dot.dataset.slideTo));start();}));
 slider?.addEventListener("mouseenter",stop);
 slider?.addEventListener("mouseleave",start);
 slider?.addEventListener("focusin",stop);
 slider?.addEventListener("focusout",start);
 document.addEventListener("visibilitychange",()=>{if(document.hidden)stop();else start();});
 show(0);start();
}
