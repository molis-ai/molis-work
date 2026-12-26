export const art=()=>`<svg class="art" viewBox="0 0 480 196" preserveAspectRatio="xMaxYMid meet" aria-hidden="true">
<defs>
<linearGradient id="topBlue" x1=".16" x2=".66" y2="1"><stop stop-color="#c8eaff"/><stop offset=".48" stop-color="#8dbaff"/><stop offset="1" stop-color="#7295ff"/></linearGradient>
<linearGradient id="leftBlue" x1=".05" x2="1" y2=".7"><stop stop-color="#3d6de8"/><stop offset=".54" stop-color="#739cff"/><stop offset="1" stop-color="#bbdfff"/></linearGradient>
<linearGradient id="rightBlue" x1="0" x2=".95" y2=".58"><stop stop-color="#7095ff"/><stop offset=".56" stop-color="#3054d3"/><stop offset="1" stop-color="#19369c"/></linearGradient>
<linearGradient id="shine" x2="1" y2="1"><stop stop-color="white" stop-opacity=".95"/><stop offset=".58" stop-color="#abcfff" stop-opacity=".51"/><stop offset="1" stop-color="#8f9cff"/></linearGradient>
<linearGradient id="threads"><stop stop-color="#91b5ff" stop-opacity="0"/><stop offset=".4" stop-color="#91b5ff" stop-opacity=".18"/><stop offset="1" stop-color="#91b5ff" stop-opacity=".06"/></linearGradient>
<radialGradient id="aura"><stop stop-color="#6592ff" stop-opacity=".69"/><stop offset="1" stop-color="#4d7bea" stop-opacity="0"/></radialGradient>
<g id="box" stroke="url(#shine)" stroke-width="1.3" stroke-linejoin="round">
<path d="M-39 0 0-22 39 0 0 22Z" fill="url(#topBlue)"/>
<path d="M-39 0 0 22 0 68-39 46Z" fill="url(#leftBlue)"/>
<path d="M39 0 0 22 0 68 39 46Z" fill="url(#rightBlue)"/>
<path d="M0-19V24L-36 44M0 24 36 44M-36 44 0 65 36 44" stroke="#d2ecff" opacity=".36" fill="none"/>
<path d="M-37 1 0 22 37 1M0 22V67" stroke="#f1f8ff" stroke-width="1.8" fill="none"/>
<path d="M-36 4 0 25 36 4" stroke="#d3e7ff" stroke-width=".8" fill="none"/>
</g></defs>
<ellipse cx="307" cy="106" rx="175" ry="110" fill="url(#aura)"/>
${Array.from({length:25},(_,i)=>`<path d="M-6 ${160+i*3}C133 ${212-i*6} 165 ${42+i*4} 272 ${102+i*2}S403 ${155-i*5} 501 ${51+i*6}" fill="none" stroke="url(#threads)" stroke-width=".8"/>`).join('')}
<g transform="translate(310 82)"><g opacity=".45" stroke="#93bbff" fill="none" stroke-width=".8"><path d="M0-57 145 26 0 108-145 26Z" stroke-dasharray="2 5"/><path d="M-120 38 0 106 120 38 0-30Z" opacity=".55"/><ellipse cy="27" rx="151" ry="57" transform="rotate(-17)"/></g>
<use href="#box" transform="translate(0 -11)" opacity=".5"/><use href="#box" transform="translate(-44 28)" opacity=".92"/><use href="#box" transform="translate(44 28)" opacity=".96"/><use href="#box" transform="translate(0 -51)" opacity=".95"/>
</g><g fill="#d6ebff">${[[202,41,1.2],[386,48,.85],[164,135,.75],[433,116,.69],[268,17,.43],[128,88,.4],[343,173,.44],[205,93,.5]].map(([x,y,s])=>`<path transform="translate(${x} ${y}) scale(${s})" d="M0-7Q.5-.5 6 0Q.5.5 0 7Q-.5.5-6 0Q-.5-.5 0-7"/>`).join('')}</g></svg>`;
