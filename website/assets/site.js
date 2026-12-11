const button=document.querySelector(".menu");const links=document.querySelector(".navlinks");button?.addEventListener("click",()=>{const opened=links.classList.toggle("open");button.setAttribute("aria-expanded",String(opened))});links?.querySelectorAll("a").forEach(a=>a.addEventListener("click",()=>{links.classList.remove("open");button?.setAttribute("aria-expanded","false")}));

const slides=[...document.querySelectorAll(".home-slider .slide")];
if(slides.length){
 const dots=[...document.querySelectorAll("[data-slide-to]")];
 const status=document.querySelector(".slider-status");
 const prev=document.querySelector("[data-slide-prev]");
 const next=document.querySelector("[data-slide-next]");
 const slider=document.querySelector(".home-slider");
 const track=document.querySelector(".slider-track");
 let current=0;
 let timer=null;
 const show=(index)=>{
  current=(index+slides.length)%slides.length;
  slides.forEach((slide,i)=>{const active=i===current;slide.classList.toggle("is-active",active);slide.setAttribute("aria-hidden",String(!active));});
  if(track)track.style.transform="translate3d(-"+(current*100)+"%,0,0)";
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


const careerForm=document.querySelector("#career-form");
if(careerForm){
 const feedback=document.querySelector("#career-feedback");
 careerForm.addEventListener("submit",(event)=>{
  event.preventDefault();
  const file=careerForm.querySelector('input[name="cv"]')?.files?.[0];
  if(!file||file.type!=="application/pdf"||!file.name.toLowerCase().endsWith(".pdf")){
   if(feedback)feedback.textContent="Lütfen PDF formatında bir CV dosyası seçin.";
   return;
  }
  if(feedback)feedback.textContent="Form arayüzü kontrol edildi. Ancak HERO TRUST'ın resmî başvuru e-posta adresi, güvenli dosya yükleme altyapısı ve KVKK aydınlatma süreci henüz tanımlanmadığı için bilgileriniz gönderilmedi. Bu sayfada gerçek kişisel veri paylaşmayın; başvuru kanalı etkinleştiğinde duyurulacaktır.";
 });
}


/* Simulated product-tour interaction: no camera, upload, or personal data */
const demoButtons=[...document.querySelectorAll("[data-demo-step]")];
if(demoButtons.length){
 const labels=["ADIM 01 / BELGE","ADIM 02 / YÜZ BİYOMETRİSİ","ADIM 03 / CANLILIK","ADIM 04 / ÖRNEK SONUÇ"];
 const titles=["Kimlik belgesi kontrolü","Selfie ve yüz eşleştirme","Canlılık kontrolü","Örnek doğrulama özeti"];
 const descriptions=[
  "Örnek ekranda, kimlik belgesinin incelenmesine yönelik arayüzü görüyorsunuz. Gerçek belge yüklenmez veya okunmaz.",
  "Bu adım, kimlik fotoğrafı ile kullanıcının selfie görüntüsünün karşılaştırılmasına yönelik tasarım yaklaşımını gösterir. Kamera açılmaz ve yüz verisi alınmaz.",
  "Canlılık kontrolünün kullanıcı akışındaki yerini gösteren temsili adımdır. Gerçek biyometrik analiz yapılmaz.",
  "Örnek senaryo tamamlandı. Gösterilen durumlar kurgusaldır; gerçek bir kişi veya doğrulama kararı hakkında bilgi vermez."
 ];
 const outcomes=["Belge kontrol ekranı gösteriliyor. Gerçek belge analizi yapılmadı.","Yüz eşleştirme adımı gösteriliyor. Biyometrik karşılaştırma yapılmadı.","Canlılık kontrol adımı gösteriliyor. Kamera veya sensör kullanılmadı.","Örnek rapor görünümü hazır. Bu sonuç gerçek doğrulama değildir."];
 const label=document.querySelector("#demo-label"),title=document.querySelector("#demo-title"),description=document.querySelector("#demo-description"),result=document.querySelector("#demo-result"),next=document.querySelector("#demo-next"),reset=document.querySelector("#demo-reset");
 let active=0;
 const render=(index)=>{
  active=Math.max(0,Math.min(3,index));
  demoButtons.forEach((button,i)=>{button.classList.toggle("is-active",i===active);button.setAttribute("aria-pressed",String(i===active));});
  if(label)label.textContent=labels[active];
  if(title)title.textContent=titles[active];
  if(description)description.textContent=descriptions[active];
  if(result)result.lastElementChild.textContent=outcomes[active];
  if(next)next.innerHTML=active===3?"Tekrar izle ↻":"Sonraki adım →";
  const art=document.querySelector(".demo-id-card");
  if(art)art.style.transform=["rotate(-7deg)","rotate(4deg) scale(.94)","rotate(0deg) scale(1.02)","rotate(0deg) scale(.9)"][active];
 };
 demoButtons.forEach((button)=>button.addEventListener("click",()=>render(Number(button.dataset.demoStep))));
 next?.addEventListener("click",()=>render(active===3?0:active+1));
 reset?.addEventListener("click",()=>render(0));
 render(0);
}
