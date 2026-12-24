// Every pose is drawn once; style.css shows the parts that match the status.
const EXTRAS = `
<g class="p-tea"><path d="M96 118h22v10a9 9 0 0 1-9 9h-4a9 9 0 0 1-9-9Z" fill="#fff" stroke="#8A7A6A" stroke-width="2"/><path d="M118 121q8 0 7 6t-9 5" fill="none" stroke="#8A7A6A" stroke-width="2"/><path class="steam" d="M103 112q-4-5 0-9t0-9M111 112q-4-5 0-9t0-9" fill="none" stroke="#B9A999" stroke-width="2" stroke-linecap="round"/></g>
<g class="p-laptop"><rect x="42" y="106" width="56" height="34" rx="5" fill="#E9EDF2" stroke="#7C8894" stroke-width="2"/><circle cx="70" cy="123" r="4" fill="#7C8894"/><rect x="34" y="139" width="72" height="6" rx="3" fill="#B7C0CA"/></g>
<g class="p-check"><circle cx="112" cy="44" r="14" fill="#5E9A24"/><path d="M105 44l5 6 10-12" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/></g>
<g class="p-smoke" fill="#8B8B8B"><circle cx="58" cy="30" r="8"/><circle cx="70" cy="22" r="11"/><circle cx="84" cy="29" r="8"/></g>
<g class="p-ask"><circle cx="112" cy="42" r="14" fill="#7A6FD0"/><path d="M107 38q0-6 5.500-6t5.500 5q0 4-5.500 6v2" fill="none" stroke="#fff" stroke-width="3.500" stroke-linecap="round"/><circle cx="112.500" cy="50.500" r="2.200" fill="#fff"/></g>`;

const face = (ink, y) => `
<g class="e-open" fill="${ink}"><circle cx="54" cy="${y}" r="5"/><circle cx="86" cy="${y}" r="5"/></g>
<g class="e-happy" fill="none" stroke="${ink}" stroke-width="3" stroke-linecap="round"><path d="M47 ${y + 2}q7-8 14 0M79 ${y + 2}q7-8 14 0"/></g>
<g class="e-calm" fill="none" stroke="${ink}" stroke-width="3" stroke-linecap="round"><path d="M47 ${y}q7 6 14 0M79 ${y}q7 6 14 0"/></g>
<g class="e-bad" fill="none" stroke="${ink}" stroke-width="3" stroke-linecap="round"><path d="M49 ${y - 4}l9 8m0-8l-9 8M82 ${y - 4}l9 8m0-8l-9 8"/></g>`;

const claude = `<svg viewBox="0 0 140 150" aria-hidden="true">
<g class="arm-up"><path d="M108 100Q126 84 124 58" fill="none" stroke="#A8512C" stroke-width="17" stroke-linecap="round"/><path d="M108 100Q126 84 124 58" fill="none" stroke="#E08A62" stroke-width="13" stroke-linecap="round"/><circle cx="124" cy="54" r="10" fill="#F0A47F" stroke="#A8512C" stroke-width="2"/></g>
<g class="figure"><path d="M34 62L40 26L64 44ZM106 62L100 26L76 44Z" fill="#E08A62" stroke="#A8512C" stroke-width="2.500" stroke-linejoin="round"/><path d="M41 50L44 36L54 44ZM99 50L96 36L86 44Z" fill="#F5B79C"/>
<path d="M26 142Q18 40 70 40Q122 40 114 142Q70 152 26 142Z" fill="#E08A62" stroke="#A8512C" stroke-width="2.500"/>
<path d="M27 104Q70 122 113 104L114 118Q70 134 26 118Z" class="scarf"/><path d="M38 112L34 136L50 134L52 116Z" class="scarf"/>
${face('#3B1D0E', 78)}<circle cx="42" cy="90" r="6" fill="#F5B79C"/><circle cx="98" cy="90" r="6" fill="#F5B79C"/><path class="m-smile" d="M63 89q7 7 14 0" fill="none" stroke="#3B1D0E" stroke-width="2.500" stroke-linecap="round"/><ellipse class="m-open" cx="70" cy="93" rx="6" ry="7" fill="#7A2E17"/></g>
${EXTRAS}
<g class="paws" fill="#E08A62" stroke="#A8512C" stroke-width="2"><circle class="tap-a" cx="46" cy="136" r="9"/><circle class="tap-b" cx="94" cy="136" r="9"/></g></svg>`;

const codex = `<svg viewBox="0 0 140 150" aria-hidden="true">
<g class="arm-up"><path d="M106 102Q126 86 124 58" fill="none" stroke="#2F8F7A" stroke-width="16" stroke-linecap="round"/><circle cx="124" cy="54" r="10" fill="#5DCAA5" stroke="#2F8F7A" stroke-width="2"/></g>
<g class="figure"><path d="M70 42V26" stroke="#2F8F7A" stroke-width="4"/><circle cx="70" cy="22" r="7" class="scarf"/><rect x="18" y="74" width="12" height="26" rx="6" fill="#2F8F7A"/><rect x="110" y="74" width="12" height="26" rx="6" fill="#2F8F7A"/>
<path d="M26 142Q18 40 70 40Q122 40 114 142Q70 152 26 142Z" fill="#5DCAA5" stroke="#2F8F7A" stroke-width="2.500"/><rect x="34" y="58" width="72" height="46" rx="20" fill="#0F3D35"/>
${face('#D9FFF1', 78)}<path class="m-smile" d="M63 89q7 6 14 0" fill="none" stroke="#D9FFF1" stroke-width="2.500" stroke-linecap="round"/><ellipse class="m-open" cx="70" cy="93" rx="5" ry="6" fill="#F0997B"/><rect x="54" y="114" width="32" height="12" rx="6" class="scarf"/></g>
${EXTRAS}
<g class="paws" fill="#5DCAA5" stroke="#2F8F7A" stroke-width="2"><circle class="tap-a" cx="46" cy="136" r="9"/><circle class="tap-b" cx="94" cy="136" r="9"/></g></svg>`;

const model = `<svg viewBox="0 0 140 150" aria-hidden="true">
<g class="sit"><g class="figure"><path d="M50 62Q38 10 52 6Q66 10 64 58M76 58Q74 10 88 6Q102 10 90 62" fill="#F6F3EC" stroke="#7D8794" stroke-width="2.500"/><path d="M54 50Q48 20 54 16Q60 20 59 48M81 48Q80 20 86 16Q92 20 86 50" class="scarf"/>
<path d="M28 142Q20 48 70 48Q120 48 112 142Q70 152 28 142Z" fill="#F6F3EC" stroke="#7D8794" stroke-width="2.500"/>${face('#2C2C2C', 82)}<ellipse cx="70" cy="97" rx="15" ry="10" fill="#E5DECE"/><path d="M63 96q7 7 14 0" fill="none" stroke="#2C2C2C" stroke-width="2.500" stroke-linecap="round"/><path d="M30 116Q70 132 110 116L111 126Q70 142 29 126Z" class="scarf"/></g>
<g class="spark" fill="#F2B632"><path d="M116 34l4 9 9 4-9 4-4 9-4-9-9-4 9-4ZM22 52l3 6 6 3-6 3-3 6-3-6-6-3 6-3Z"/></g></g>
<g class="bed"><rect x="8" y="76" width="10" height="66" rx="4" fill="#5C7896"/><rect x="122" y="100" width="10" height="42" rx="4" fill="#5C7896"/><rect x="12" y="118" width="116" height="16" rx="4" fill="#7E99B5"/><rect x="20" y="96" width="44" height="24" rx="10" fill="#fff" stroke="#B4C3D2" stroke-width="2"/>
<path d="M26 86Q2 74 6 66Q18 62 36 78" fill="#F6F3EC" stroke="#7D8794" stroke-width="2.500"/><ellipse cx="48" cy="94" rx="27" ry="23" fill="#F6F3EC" stroke="#7D8794" stroke-width="2.500"/><path d="M34 94q5 5 10 0M54 94q5 5 10 0" fill="none" stroke="#2C2C2C" stroke-width="2.500" stroke-linecap="round"/><path d="M62 126V108Q92 92 126 108V126Z" class="scarf"/>
<g class="zzz" fill="none" stroke="#21384F" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"><path d="M78 72h11l-11 13h11"/><path d="M98 46h14l-14 17h14"/></g></g></svg>`;

export const DRAW = { claude, codex, model };

export function tone(seed) {
  let h = 7;
  for (const ch of seed) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return h % 6;
}
export function draw(kind, seed) {
  const box = document.createElement('span');
  box.className = `figure-box tone-${tone(seed)}`;
  box.innerHTML = DRAW[kind]; // fixed drawings above, never text from outside
  return box;
}
