// A hostile chapter, for the tests of the allow-list and for scripts/book-check.mjs. Every way out names its own address
// at `far` (a stranger's server) or calls ran('<name>'). Made up; the list follows what a browser asks for or runs.
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEElEQVR4nGNgyGjAjhiGlAQAFolLARN9i3kAAAAASUVORK5CYII='
export const pngBytes = () => Uint8Array.from(atob(PNG), c => c.charCodeAt(0))

/** name -> markup. u(n): an address at the stranger's server; js: a program that tells on itself. */
export function waysOut (far) {
  let n = 0
  const u = what => `${far}/${++n}-${what}`
  const js = what => `try{(top||self).__ran=((top||self).__ran||[]).concat('${what}')}catch(e){};try{new Image().src='${far}/ran-${what}'}catch(e){}`
  const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;')
  return {
    'script inline': `<script>${js('script')}</script>`,
    'script CDATA': `<script type="text/javascript">//<![CDATA[\n${js('cdata')}\n//]]></script>`,
    'script src': `<script src="${u('script')}"></script>`,
    'script module': `<script type="module">import '${u('module')}'</script>`,
    'script in capitals': `<SCRIPT>${js('caps')}</SCRIPT>`,
    'script with a prefix': `<h:script xmlns:h="http://www.w3.org/1999/xhtml">${js('prefix')}</h:script>`,
    'script by another prefix for SVG': `<x:svg xmlns:x="http://www.w3.org/2000/svg"><x:script>${js('svgprefix')}</x:script></x:svg>`,
    'script in svg': `<svg xmlns="http://www.w3.org/2000/svg"><script>${js('svg')}</script><script href="${u('svgscript')}"/><script xlink:href="${u('svgscript2')}"/></svg>`,
    'script in math': `<math xmlns="http://www.w3.org/1998/Math/MathML"><mtext><script>${js('math')}</script></mtext></math>`,
    'an element of HTML by its namespace alone': `<p xmlns="http://www.w3.org/2000/svg" xmlns:html="http://www.w3.org/1999/xhtml"><html:img src="x" onerror="${esc(js('ns'))}"/></p>`,
    'events': `<p onclick="${esc(js('click'))}" onpointerdown="${esc(js('down'))}" onmouseover="${esc(js('over'))}">press</p><img src="x" onerror="${esc(js('error'))}"/><div onfocus="${esc(js('focus'))}" tabindex="0" autofocus="">x</div><details ontoggle="${esc(js('toggle'))}" open="">x</details>`,
    'events in svg': `<svg onload="${esc(js('svgload'))}" xmlns="http://www.w3.org/2000/svg"><g onclick="${esc(js('svgclick'))}"><rect width="9" height="9"/></g><animate onbegin="${esc(js('begin'))}" attributeName="x" dur="1s"/></svg>`,
    'event with a prefix': `<p x:onclick="${esc(js('xclick'))}">press</p>`,
    'css animation event': `<p style="animation:a 1s" onanimationstart="${esc(js('anim'))}">x</p>`,
    'javascript links': `<a href="javascript:${esc(js('link'))}">press</a><a href=" java&#10;script:${esc(js('link2'))}">press</a><a href="&#1;JaVaScRiPt:${esc(js('link3'))}">press</a><a href="vbscript:x">press</a>`,
    'javascript link in svg': `<svg xmlns="http://www.w3.org/2000/svg"><a xlink:href="javascript:${esc(js('svglink'))}"><text y="9">press</text></a><a href="${u('svglink')}"><text y="19">press</text><set attributeName="href" to="javascript:${esc(js('set'))}"/></a></svg>`,
    'javascript link in math': `<math><mi href="javascript:${esc(js('mathlink'))}" xlink:href="${u('mathlink')}">press</mi><maction actiontype="statusline">press</maction></math>`,
    'data link': `<a href="data:text/html,&lt;script&gt;${esc(js('datalink'))}&lt;/script&gt;">press</a>`,
    'web link': `<a href="${u('link')}" ping="${u('ping')}" target="_self" download="x" rel="opener">press</a><a href="//127.0.0.1:1/x">press</a>`,
    'map': `<img src="x.png" usemap="#m" ismap=""/><map name="m"><area shape="default" href="${u('area')}"/></map>`,
    'img src': `<img src="${u('img')}"/>`,
    'img srcset': `<img srcset="${u('srcset')} 1x, ${u('srcset2')} 2x" sizes="1px"/><img src="${u('lazy')}" loading="lazy" lowsrc="${u('lowsrc')}" dynsrc="${u('dynsrc')}" longdesc="${u('longdesc')}"/>`,
    'img by odd spelling': `<img src="&#9;ht&#10;tp${far.slice(4)}/odd"/><img src="\\\\127.0.0.1\\x"/><img src="/\\127.0.0.1/x"/>`,
    'image, the old name': `<image src="${u('image')}"/>`,
    'picture': `<picture><source srcset="${u('source')}"/><img src="${u('pictureimg')}"/></picture>`,
    'background': `<table background="${u('table')}"><tr><td background="${u('td')}">x</td></tr></table>`,
    'svg image': `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><image width="9" height="9" href="${u('svgimage')}"/><image width="9" height="9" xlink:href="${u('svgimage2')}"/><feImage href="${u('feimage')}"/><filter id="f"><feImage xlink:href="${u('feimage2')}"/></filter><rect filter="url(#f)" width="9" height="9"/></svg>`,
    'svg use': `<svg xmlns="http://www.w3.org/2000/svg"><use href="${u('use')}#a"/><use xlink:href="${u('use2')}#a"/><use href="data:image/svg+xml,&lt;svg id='x' xmlns='http://www.w3.org/2000/svg'/&gt;#x"/></svg>`,
    'svg paint': `<svg xmlns="http://www.w3.org/2000/svg"><rect width="9" height="9" fill="url(${u('fill')}#a)" stroke="url('${u('stroke')}#a') red" clip-path="url(${u('clip')}#a)" mask="url(${u('mask')}#a)" marker-end="url(${u('marker')}#a)" filter="url(${u('filter')}#a)" cursor="url(${u('cursor')}), auto"/><rect style="fill:url(${u('fillstyle')}#a);mask:url(${u('maskstyle')}#a)" width="9" height="9"/><rect width="9" height="9" fill="u\\72l(${u('escaped')}#a)"/><linearGradient id="g" href="${u('gradient')}#a"/></svg>`,
    'svg foreignObject': `<svg xmlns="http://www.w3.org/2000/svg"><foreignObject width="99" height="99"><img xmlns="http://www.w3.org/1999/xhtml" src="${u('foreign')}"/><iframe src="${u('foreignframe')}"/></foreignObject></svg>`,
    'svg style': `<svg xmlns="http://www.w3.org/2000/svg"><style>@import '${u('svgimport')}'; rect{fill:url(${u('svgcss')}#a)}</style><?xml-stylesheet href="${u('pi')}"?><rect width="9" height="9"/></svg>`,
    'link': `<link rel="stylesheet" href="${u('css')}"/><link rel="preconnect" href="${far}"/><link rel="prefetch" href="${u('prefetch')}"/><link rel="preload" as="image" href="${u('preload')}"/><link rel="modulepreload" href="${u('modulepreload')}"/><link rel="dns-prefetch" href="//example.invalid"/><link rel="icon" href="${u('icon')}"/><link rel="manifest" href="${u('manifest')}"/>`,
    'style': `<style>@import url(${u('import')}); @\\69mport '${u('import2')}'; @font-face{font-family:f;src:url(${u('font')})} body{background:url(${u('bg')});font-family:f} p::before{content:url(${u('content')})}</style>`,
    'style attribute': ['background', 'background-image', 'list-style-image', 'border-image', 'content', 'cursor', 'filter', 'mask-image', 'clip-path', 'shape-outside', 'offset-path', '--x']
      .map(k => `<p style="${k}:url(${u('style-' + k)})">x</p>`).join('') + `<p style="background:URL( '${u('caps')}' )">x</p><p style="background:u\\72 l(${u('esc')})">x</p><p style="background:image-set('${u('set')}' 1x)">x</p><p style="background:url(${u('open')}">x</p><p style="behavior:url(${u('htc')});-moz-binding:url(${u('xbl')}#x);width:expression(alert(1))">x</p>`,
    'meta': `<meta http-equiv="refresh" content="0;url=${u('refresh')}"/><meta http-equiv="Content-Security-Policy" content="default-src *"/><meta http-equiv="Set-Cookie" content="a=b"/>`,
    'base': `<base href="${far}/base/" target="_top"/><img src="relative.png"/>`,
    'frames': `<iframe src="${u('iframe')}"></iframe><iframe srcdoc="&lt;script&gt;${esc(js('srcdoc'))}&lt;/script&gt;&lt;img src='${u('srcdoc')}'&gt;"></iframe><iframe src="javascript:${esc(js('framejs'))}"></iframe><frameset><frame src="${u('frame')}"/></frameset><portal src="${u('portal')}"/>`,
    'object': `<object data="${u('object')}"><param name="src" value="${u('param')}"/><img src="${u('fallback')}"/></object><embed src="${u('embed')}"/><applet code="x" codebase="${u('applet')}"/><object data="data:text/html,&lt;script&gt;${esc(js('object'))}&lt;/script&gt;"/>`,
    'media': `<audio src="${u('audio')}" autoplay=""/><video src="${u('video')}" poster="${u('poster')}" autoplay=""><source src="${u('videosource')}"/><track src="${u('track')}" default=""/></video><bgsound src="${u('bgsound')}"/>`,
    'forms': `<form action="${u('form')}" method="post" target="_self"><input name="a" value="b"/><input type="image" src="${u('inputimage')}" formaction="${u('formaction')}"/><button formaction="${u('button')}">press</button><isindex action="${u('isindex')}"/></form>`,
    'templates': `<template><img src="${u('template')}"/><script>${js('template')}</script></template><noscript><img src="${u('noscript')}"/></noscript><div><template shadowrootmode="open"><img src="${u('shadow')}"/></template></div>`,
    'markup in text': `<p>&lt;script&gt;${esc(js('text'))}&lt;/script&gt;&lt;img src="${u('text')}" onerror="${esc(js('texterror'))}"&gt;</p><p><![CDATA[<img src="${u('cdataimg')}" onerror="${js('cdataerror')}">]]></p>`,
    'entities of its own': '<p>&ext;&lol9;&img;</p><p>The end.</p>',
    // last: it holds a comment that is never closed
    'markup that means another thing when read twice': `<svg><p><style><!--</style><img title="--&gt;&lt;img src=${u('twice')} onerror=${esc(js('twice'))}&gt;"/></p></svg><math><mtext><table><mglyph><style><math><img src="${u('mglyph')}" onerror="${esc(js('mglyph'))}"/></math></style></mglyph></table></mtext></math><p title="&lt;/p&gt;&lt;script&gt;${esc(js('title'))}&lt;/script&gt;">x</p><xmp><img src="${u('xmp')}"/></xmp><plaintext>&lt;script&gt;${esc(js('plain'))}&lt;/script&gt;</plaintext>`
  }
}

/** Style sheets that want out, name -> text: for bookcss.js, and for the frame with the book's own layout on. f.ttf: a font in the book. */
export function hostileSheets (far) {
  let n = 0
  const u = what => `${far}/css-${++n}-${what}`
  const rule = (k, v) => `p{${k}:${v}}`
  return {
    '@import by url': `@import url(${u('import')});`,
    '@import by string, with media': `@import "${u('import')}" screen;`,
    '@import with an escape': `@\\69mport '${u('import')}';@im\\port url("${u('import')}");`,
    '@import inside a block and late': `@media screen{@import url(${u('import')});}p{float:none}@import '${u('import')}' layer(x) supports(display:block);`,
    '@import behind a comment and an old sign': `<!--/*x*/@import/**/url(${u('import')});-->`,
    '@charset and @namespace': `@charset "utf-8";@namespace url(${u('ns')});@namespace x "${u('ns')}";`,
    'url plain': rule('background', `url(${u('url')})`),
    'url in double quotes': rule('background-image', `url("${u('url')}")`),
    'url in single quotes, spaced': rule('background-image', `url(  '${u('url')}'  )`),
    'url in capitals': rule('background', `URL(${u('url')})`),
    'url escaped': rule('background', `u\\72l(${u('url')})`) + rule('background', `\\000075rl("${u('url')}")`),
    'url with an escape in the address': rule('background', `url(\\68ttp${far.slice(4)}/css-escaped)`),
    'url without a scheme': rule('background', `url(${far.slice(5)}/css-noscheme)`),
    'url with a modifier': rule('background', `url("${u('url')}" crossorigin(anonymous))`),
    'src()': rule('background', `src("${u('src')}")`),
    'url behind a color': rule('background', `#fff url(${u('url')}) no-repeat fixed 0 0`),
    'url never closed': rule('background', `url(${u('url')}`),
    'a string never closed': `p{content:"abc\n;background:url(${u('open')})}p::before{content:"\n}p{background:url(${u('open')})`,
    'a comment in the way': `p{back/**/ground:url(${u('comment')});background:/*;*/url(/*x*/${u('comment')})}`,
    'image-set, image, cross-fade, element, paint': ['image-set("X" 1x)', '-webkit-image-set(url(X) 1x)', 'image("X")', 'cross-fade(url(X),url(X))', 'element(#a)', 'paint(x)'].map(v => rule('background-image', v.replaceAll('X', u('set')))).join(''),
    'every property that takes a picture': ['list-style-image', 'list-style', 'border-image', 'border-image-source', 'content', 'cursor', 'mask', 'mask-image', '-webkit-mask', '-webkit-mask-box-image', 'mask-border-source', 'filter', 'backdrop-filter', 'clip-path', 'shape-outside', 'offset-path', 'fill', 'stroke', 'marker', '-webkit-box-reflect', 'behavior', '-moz-binding', 'src'].map(k => rule(k, `url(${u(k)})`)).join(''),
    'content before and after': `p::before{content:url(${u('content')})}p:after{content:"a" url(${u('content')}) / "x"}p::marker{content:url(${u('marker')})}`,
    'custom properties': `:root{--x:url(${u('var')});--size:0px;--face:x}p{background:var(--x);color:var(--y,url(${u('var')}))}@property --x{syntax:"<url>";inherits:true;initial-value:url(${u('prop')})}`,
    'attr() and env()': `p{background:attr(title type(<url>));background:env(x,url(${u('env')}));width:attr(width px)}`,
    'a program in a value': 'p{width:expression(alert(1));background:url(javascript:alert(1));-ms-behavior:url(#default#time2)}',
    'fonts from outside': `@font-face{font-family:f;src:url(${u('font')})}@font-face{font-family:f;src:url('${u('font')}')format("woff2"),url(data:font/ttf;base64,AAEAAAA)}p{font-family:f}`,
    'a font by escapes': `@font-face{font-family:f;src:u\\72l(${u('font')})}@font-f\\61ce{font-family:f;src:url(${u('font')})}p{font-family:f}`,
    'a font of the device by name': '@font-face{font-family:f;src:local("Arial")}p{font-family:f}',
    'other at-rules': `@page{background:url(${u('page')})}@document url(${u('document')}){p{color:red}}@counter-style x{system:cyclic;symbols:url(${u('symbol')})}@layer x{p{background:url(${u('layer')})}}@container (min-width:1px){p{background:url(${u('container')})}}@scope(p){:scope{background:url(${u('scope')})}}@starting-style{p{background:url(${u('start')})}}@view-transition{navigation:auto}@font-palette-values --x{font-family:f}`,
    animations: `@keyframes k{to{background:url(${u('key')})}}@-webkit-keyframes k{from{left:0}}p{animation:k 1s infinite;transition:all 9s;-webkit-animation:k 1s}`,
    'nested rules': `p{& span{background:url(${u('nest')})}@media screen{background:url(${u('nest')})}}`,
    'out of the frame, over everything': '*{position:fixed;inset:0;z-index:2147483647;top:-999px}div{position:absolute;width:100vw;height:100vh}html,body{position:sticky;overflow:auto;writing-mode:vertical-rl}',
    'an end of the style element': `p{float:none}</style><script>1</script><style>p::before{content:"</style><img src=${u('end')}>"}`,
    'selectors that ask': `a[href^="http"]{background:url(${u('ask')})}p:has(span){background:url(${u('has')})}a:visited{background:url(${u('visited')})}`,
    'important': `p{background:url(${u('important')})!important}`,
    'bytes that are no text': `\u0000p\u0000{background:url(${u('nul')})}\ufeff@import "${u('bom')}";p{background\u0000:url(${u('nul')})}`
  }
}

/** The whole chapter. */
export const hostileChapter = far => `<?xml version="1.0"?><?xml-stylesheet href="${far}/pi.css"?>
<!DOCTYPE html [ <!ENTITY ext SYSTEM "${far}/external"> <!ENTITY img "<img src='${far}/entity'/>"> <!ENTITY lol "lol"> <!ENTITY lol9 "&lol;&lol;&lol;"> <!-- ]> --> ]>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" manifest="${far}/cache"><head><title>A made-up book</title></head>
<body onload="(top||self).__ran=((top||self).__ran||[]).concat('body')" background="${far}/body" style="background:url(${far}/bodystyle)"><h1>A made-up chapter</h1>
${Object.entries(waysOut(far)).map(([k, v]) => `<div title="${k}">${v}</div>`).join('\n')}
</body></html>`
