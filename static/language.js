(function(){
"use strict";
const languages=[["en","English"],["hi","हिन्दी"],["as","অসমীয়া"],["brx","बड़ो"],["njz","Nyishi — not yet supported"],["mni","মৈতৈলোন্"],["kha","Khasi"],["grt","Garo — not yet supported"],["lus","Mizo"],["njo","Ao — not yet supported"],["ne","नेपाली"],["lep","Lepcha — not yet supported"],["trp","ককবরক"],["bn","বাংলা"]];
const copy={
en:["Dashboard","Early Warning","Data Sources","About","Feedback & Bug Reports","GitHub Repository","AI MONITORING","How it works","NORTHEAST INDIA LANDSLIDE INTELLIGENCE","Assess landslide susceptibility before disaster.","Search Northeast India — e.g. Shillong, Sikkim, Nagaland","Search","Northeast India Risk Map","Click inside the highlighted region"],
hi:["डैशबोर्ड","पूर्व चेतावनी","डेटा स्रोत","परिचय","प्रतिक्रिया और समस्या रिपोर्ट","GitHub रिपॉज़िटरी","AI निगरानी","यह कैसे काम करता है","पूर्वोत्तर भारत भूस्खलन जानकारी","आपदा से पहले भूस्खलन संवेदनशीलता का आकलन करें।","पूर्वोत्तर भारत में स्थान खोजें — जैसे शिलांग, सिक्किम, नागालैंड","खोजें","पूर्वोत्तर भारत जोखिम मानचित्र","चिह्नित क्षेत्र के अंदर क्लिक करें"],
as:["ডেশ্বব’ৰ্ড","আগজাননী","তথ্যৰ উৎস","পৰিচয়","মতামত আৰু সমস্যা","GitHub ভঁৰাল","AI নিৰীক্ষণ","ই কেনেকৈ কাম কৰে","উত্তৰ-পূব ভাৰতৰ ভূমিস্খলন তথ্য","দুৰ্যোগৰ আগতে ভূমিস্খলনৰ সম্ভাৱনা মূল্যায়ন কৰক।","উত্তৰ-পূব ভাৰতৰ স্থান বিচাৰক","বিচাৰক","উত্তৰ-পূব ভাৰতৰ বিপদ মানচিত্ৰ","চিহ্নিত অঞ্চলত ক্লিক কৰক"],
brx:["डेशबर्ड","आगजाथाय","डाटा फोरोंथाय","बिजाब","फिनथाय आरो गोरोन्थि","GitHub","AI नायबिजिर","बे माबोरै मावो","नोंथांनि भुजखांनि बेंथाय","बिजाबनि सिगां भुजखांनि गोनांथिनि बिथोन लानाय।","नोंथांनि थावनि नागिर","नागिर","नोंथांनि थावनि नक्सा","चिन्हित जायगायाव क्लिक खालाम"],
njz:["Dashboard","Early Warning","Data Sources","About","Feedback","GitHub Repository","AI Monitoring","How it works","Northeast India Landslide Intelligence","Assess landslide susceptibility before disaster.","Search a place in Northeast India","Search","Northeast India Risk Map","Click inside the highlighted region"],
mni:["ডেশবোর্ড","অহানবা ৱারোল","ডাটা মফম","মরম","মতামত","GitHub","AI মীতৈ","করম্না থবক তৌরি","উত্তর-পূর্ব ভারতগী ভূমিস্খলন","অপদাগী মমাংদা ভূমিস্খলনগী সম্ভাবনা শেমদোকউ।","উত্তর-পূর্ব ভারতদা মফম থিবা","থিবা","উত্তর-পূর্ব ভারতগী মানচিত্র","চিহ্নিত মফমদা ক্লিক তৌ"],
kha:["Dashboard","Early Warning","Data Sources","About","Feedback & Bug Reports","GitHub Repository","AI Monitoring","How it works","Northeast India Landslide Intelligence","Assess landslide susceptibility before disaster.","Search Northeast India locations","Search","Northeast India Risk Map","Click inside the highlighted region"],
grt:["Dashboard","Early Warning","Data Sources","About","Feedback & Bug Reports","GitHub Repository","AI Monitoring","How it works","Northeast India Landslide Intelligence","Assess landslide susceptibility before disaster.","Search Northeast India locations","Search","Northeast India Risk Map","Click inside the highlighted region"],
lus:["Dashboard","Early Warning","Data Sources","About","Feedback & Bug Reports","GitHub Repository","AI Monitoring","How it works","Northeast India Landslide Intelligence","Assess landslide susceptibility before disaster.","Northeast India hmun zawng rawh","Search","Northeast India Risk Map","Hmun rawng chhinchhiahah click rawh"],
njo:["Dashboard","Early Warning","Data Sources","About","Feedback & Bug Reports","GitHub Repository","AI Monitoring","How it works","Northeast India Landslide Intelligence","Assess landslide susceptibility before disaster.","Northeast India nungjiba bushir","Search","Northeast India Risk Map","Highlighted region nung click"],
ne:["ड्यासबोर्ड","पूर्व चेतावनी","डेटा स्रोत","परिचय","प्रतिक्रिया र समस्या रिपोर्ट","GitHub भण्डार","AI निगरानी","यसले कसरी काम गर्छ","उत्तरपूर्व भारत पहिरो जानकारी","विपत्तिअघि पहिरोको जोखिम मूल्याङ्कन गर्नुहोस्।","उत्तरपूर्व भारतको स्थान खोज्नुहोस्","खोज्नुहोस्","उत्तरपूर्व भारत जोखिम नक्सा","चिन्ह लगाइएको क्षेत्रमा क्लिक गर्नुहोस्"],
lep:["Dashboard","Early Warning","Data Sources","About","Feedback & Bug Reports","GitHub Repository","AI Monitoring","How it works","Northeast India Landslide Intelligence","Assess landslide susceptibility before disaster.","Search Northeast India locations","Search","Northeast India Risk Map","Click inside the highlighted region"],
trp:["Dashboard","Early Warning","Data Sources","About","Feedback & Bug Reports","GitHub Repository","AI Monitoring","How it works","Northeast India Landslide Intelligence","Assess landslide susceptibility before disaster.","Tripura o Northeast India ni thangnai","Search","Northeast India Risk Map","Chinho thangnai jagay click khlai"],
bn:["ড্যাশবোর্ড","আগাম সতর্কতা","তথ্যের উৎস","পরিচিতি","মতামত ও সমস্যা প্রতিবেদন","GitHub সংগ্রহশালা","AI পর্যবেক্ষণ","এটি কীভাবে কাজ করে","উত্তর-পূর্ব ভারতের ভূমিধস তথ্য","বিপর্যয়ের আগে ভূমিধসের সম্ভাবনা মূল্যায়ন করুন।","উত্তর-পূর্ব ভারতের স্থান খুঁজুন — যেমন শিলং, সিকিম, নাগাল্যান্ড","খুঁজুন","উত্তর-পূর্ব ভারতের ঝুঁকি মানচিত্র","চিহ্নিত অঞ্চলের মধ্যে ক্লিক করুন"]
};
const selectors=['.nav-links a[href="/"]','.nav-links a[href="/early-warning"]','.nav-links a[href="/sources"]','.nav-links a[href="/about"]','.nav-links a[href="/feedback"]','.nav-links a[href*="github.com"]','.nav-right .live','#about','.hero .eyebrow','.hero h1','#location-search','#search-button','.map-card .top h2','.map-card .top label'];
function apply(code){
  const values=copy[code]||copy.en;
  selectors.forEach((selector,index)=>{
    const el=document.querySelector(selector);if(!el)return;
    if(index===10)el.placeholder=values[index];
    else if(index===6)el.textContent="● "+values[index];
    else el.textContent=values[index];
  });
  document.documentElement.lang=code;
  document.querySelectorAll(".lg-language-select").forEach(s=>s.value=code);
  try{localStorage.setItem("lg-language",code);}catch(_){}
  if(code==="en"){const combo=document.querySelector(".goog-te-combo");if(combo){combo.value="";combo.dispatchEvent(new Event("change"));}return;}
  const combo=document.querySelector(".goog-te-combo");
  if(combo&&googleCodes[code]){combo.value=googleCodes[code];combo.dispatchEvent(new Event("change"));}
}
const googleCodes={hi:"hi",as:"as",brx:"brx",mni:"mni",kha:"kha",lus:"lus",ne:"ne",trp:"trp",bn:"bn"};
window.googleTranslateElementInit=function(){
  if(!document.getElementById("google_translate_element")){const host=document.createElement("div");host.id="google_translate_element";host.setAttribute("aria-hidden","true");host.style.cssText="position:absolute;left:-9999px;top:-9999px;width:1px;height:1px;overflow:hidden";document.body.appendChild(host);}
  if(!window.google||!google.translate)return;
  new google.translate.TranslateElement({pageLanguage:"en",includedLanguages:"hi,as,brx,mni,kha,lus,ne,trp,bn",autoDisplay:false},"google_translate_element");
  let saved="en";try{saved=localStorage.getItem("lg-language")||detect();if(saved!=="en"&&!googleCodes[saved])saved=detect();}catch(_){saved=detect();}
  const applyWhenReady=()=>{
    const combo=document.querySelector(".goog-te-combo");
    if(!combo){setTimeout(applyWhenReady,150);return;}
    if(saved!=="en"&&googleCodes[saved]){combo.value=googleCodes[saved];combo.dispatchEvent(new Event("change"));}
  };
  applyWhenReady();
};

function detect(){const candidates=(navigator.languages||[navigator.language||"en"]).map(x=>String(x).toLowerCase());for(const candidate of candidates){const exact=languages.find(x=>(candidate===x[0]||candidate.startsWith(x[0]+"-"))&&(x[0]==="en"||googleCodes[x[0]]));if(exact)return exact[0];const base=candidate.split("-")[0],match=languages.find(x=>x[0]===base&&(x[0]==="en"||googleCodes[x[0]]));if(match)return match[0];}return"en";}
function makeSelect(className){const select=document.createElement("select");select.className="lg-language-select "+className;select.setAttribute("aria-label","Choose website language");languages.forEach(([code,name])=>{const option=document.createElement("option");option.value=code;option.textContent=name;option.disabled=code!=="en"&&!googleCodes[code];select.appendChild(option);});select.addEventListener("change",()=>apply(select.value));return select;}
function init(){if(!document.getElementById("google_translate_element")){const host=document.createElement("div");host.id="google_translate_element";host.setAttribute("aria-hidden","true");host.style.cssText="position:absolute;left:-9999px;top:-9999px;width:1px;height:1px;overflow:hidden";document.body.appendChild(host);}const desktop=document.querySelector(".nav-right")||document.querySelector(".feedback-nav");if(desktop&&!desktop.querySelector(".lg-language-select"))desktop.appendChild(makeSelect("lg-language-desktop"));const mobile=document.querySelector(".mobile-nav-heading");if(mobile&&!mobile.querySelector(".lg-language-select"))mobile.appendChild(makeSelect("lg-language-mobile"));let saved=null;try{saved=localStorage.getItem("lg-language");}catch(_){}apply(languages.some(x=>x[0]===saved&&(x[0]==="en"||googleCodes[x[0]]))?saved:detect());}
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",init,{once:true});else init();
const gt=document.createElement("script");gt.src="https://translate.google.com/translate_a/element.js?cb=googleTranslateElementInit";gt.async=true;document.head.appendChild(gt);
})();