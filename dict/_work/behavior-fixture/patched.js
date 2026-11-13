const tPo=JSON.parse(`{"demo":{"hello":"Hello","brand":"Devin session","greet":"Hello {{name}}","count":"{0} items","bold":"Click <b>here</b>","file":"&&File","pct":"%s done","settings":"Settings"},"second":{"save":"Save","open":"Open {0}"}}`);
const iPo=JSON.parse(`{"reviewDemo":{"approve":"Approve","reject":"Reject"}}`);
resources:/*devin-zh-desktop:v1*/(r=>{try{}catch(e){}const P={"translation":{"demo":{"hello":"你好","brand":"Devin 会话","greet":"你好 {{name}}","count":"{0} 项","bold":"点击 <b>这里</b>","file":"文件(&F)","pct":"%s 已完成","settings":"设置"},"second":{"save":"保存","open":"打开 {0}"}},"review":{"reviewDemo":{"approve":"批准","reject":"拒绝"}}};for(const L in P){}return r;})(res),
;/*devin-zh-desktop:dom:v1*/
;(function(){
if(typeof document==='undefined')return;
try{
var P={"exact":{"Hello":"你好","Settings":"设置","Open {0}":"打开 {0}","Save":"保存"},"tpl":[["^Open (.+?)$","打开 $1"]]};
var EX=P.exact||{}, TPL=(P.tpl||[]).map(function(p){return [new RegExp(p[0]),p[1]];});
var SKIP="pre,code,textarea,input,select,option,script,style,.monaco-editor,[contenteditable]";
var SEL="button,a,label,span,p,div,li,td,th,h1,h2,h3,h4,h5,h6,summary,figcaption,legend,strong,em,small";
function tr(s){
  if(typeof s!=='string'||!s)return null;
  if(Object.prototype.hasOwnProperty.call(EX,s))return EX[s];
  for(var i=0;i<TPL.length;i++){var m=s.match(TPL[i][0]);if(m){var o=TPL[i][1];for(var j=1;j<m.length;j++){o=o.split('$'+j).join(m[j]);}return o;}}
  return null;
}
function visit(root){
  var els=root.querySelectorAll?root.querySelectorAll(SEL):[];
  for(var i=0;i<els.length;i++){
    var el=els[i];
    if(el.closest&&el.closest(SKIP))continue;
    if(el.getAttribute&&el.getAttribute('data-devin-zh')==='1')continue;
    var c=el.firstChild;
    while(c){var nx=c.nextSibling;
      if(c.nodeType===3){var t=c.nodeValue;
        if(t&&t.length<=200){var v=tr(t.trim());
          if(v&&v!==t.trim()){var pad=t.match(/^\s+/);c.nodeValue=(pad?pad[0]:'')+v;}}}
      c=nx;}
    if(el.setAttribute)el.setAttribute('data-devin-zh','1');
  }
}
var mo=new MutationObserver(function(list){
  for(var i=0;i<list.length;i++){var an=list[i].addedNodes;
    for(var j=0;j<an.length;j++){if(an[j].nodeType===1)visit(an[j]);}}});
mo.observe(document.documentElement,{childList:true,subtree:true});
visit(document.documentElement);
if(typeof window!=='undefined')window.__devinZhDom={exact:Object.keys(EX).length,templates:TPL.length};
}catch(e){if(typeof window!=='undefined')window.__devinZhDom=null;}
})();

