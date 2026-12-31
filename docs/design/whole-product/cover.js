/* 项目封面，取自 91-0c 的 Mention 原型（原 docs/design/workbench-mention/Mention.html，已移入 Git 历史 a45ddf09fc） */
const COVER = (title, when, label) => {
  return `<div class="cover" aria-label="${title}">
 <svg viewBox="0 0 900 190" role="img" aria-label="${label}" preserveAspectRatio="xMidYMid slice">
 <defs><linearGradient id="sky" x2="0" y2="1"><stop stop-color="#182a59"/><stop offset="1" stop-color="#8298cb"/></linearGradient>
 <clipPath id="glint"><path d="M685 111 L752 111 803 198 613 198Z"/></clipPath>
 <filter id="grain"><feTurbulence type="fractalNoise" baseFrequency=".81" numOctaves="3" stitchTiles="stitch"/></filter></defs>
 <path fill="url(#sky)" d="M0 0h900v190H0z"/>
 ${Array.from({ length: 51 }, (_, j) => `<circle cx="${(j * 719) % 899}" cy="${(j * 61) % 96}" r="${j % 7 === 0 ? 1 : 0.47}" fill="#fffcdb" opacity="${j % 3 ? 0.58 : 0.82}"/>`).join("")}
 <circle cx="721" cy="81" r="47" fill="#fbeac2"/>
 <path d="M0 110Q82 83 165 103T291 106T405 96T549 98L637 111L900 100V190H0" fill="#3c5886"/>
 <path d="M0 86L92 102 180 97 305 113 401 105 503 110 632 117 733 107 774 99 813 97 856 76 900 68V190H0" fill="#243963"/>
 <path d="M0 116H900V190H0Z" fill="#526f9c"/>
 <g stroke="#a4b6cd" stroke-linecap="round" opacity=".57">${Array.from({ length: 79 }, (_, j) => `<path d="M${(j * 97) % 900} ${118 + ((j * 433) % 71)}h${6 + ((j * 17) % 54)}"/>`).join("")}</g>
 <g stroke="#f9daa1" stroke-linecap="round" clip-path="url(#glint)">${Array.from({ length: 31 }, (_, j) => `<path stroke-width="${1 + (j % 3) * 0.35}" d="M${((j * 97) % 72) + 659} ${116 + j * 2.42}h${5 + ((j * 17) % 59)}"/>`).join("")}</g>
 <g fill="#0f203e"><path d="M0 108Q161 115 276 149T520 172L622 190H0M900 113L872 122L830 139L849 146L806 159L758 190H900Z"/>
 <path d="M546 150h86l-14 6h-55Z"/><path stroke="#172647" stroke-width="1.5" d="M587 115v36"/>
 <path fill="#f6e6c9" d="M584 119l-24 27h24ZM590 125v20h13Z"/>
 ${[0, 1, 2, 3, 4, 5, 6, 7, 8].map((j) => `<path transform="translate(${823 + j * 12} ${145 - 3.1 * j}) scale(${0.5 + ((j * 59) % 14) / 20})" d="M0 0v-13h-10l5-10h-3l6-11h-3l6-22 6 22H4l7 11H7l6 10H3V0Z"/>`).join("")}</g>
 <path d="M0 0H900V190H0Z" filter="url(#grain)" opacity=".11"/></svg>
 <div><small>${when}</small><h1>${title}</h1></div></div>`;
};
