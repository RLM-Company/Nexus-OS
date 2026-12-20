// Inline versions of KosmoraBrandMark and Companion for the script-free API gateway.
export const brand = `<svg aria-hidden="true" width="34" height="34" viewBox="30 7 650 650">
 <defs><linearGradient id="brand" x2=".28" y2="1"><stop stop-color="#ff8bab"/><stop offset=".36" stop-color="#f15be4"/><stop offset="1" stop-color="#7424ed"/></linearGradient></defs>
 <path fill-rule="evenodd" fill="url(#brand)" d="M92 443 Q22 302 108 181 C-5 -110 229 9 377 301 C283 161 36 262 92 443Z M162 131 Q143 56 209 106Z
M287 89 Q439 94 506 235 C792 266 594 456 266 409 C466 381 451 133 287 89Z M523 305 Q595 325 522 361Z
M498 436 Q414 575 260 559 C77 807 20 526 231 262 C155 454 368 569 498 436Z M143 506 Q131 588 191 535Z"/></svg>`;

export const companion = `<svg aria-hidden="true" class="k-friend" viewBox="0 0 200 188">
      <defs>
        <radialGradient id="pet-body" cx=".43" cy=".35" r=".68">
          <stop stop-color="#33038d" />
          <stop offset=".5" stop-color="#6008d5" />
          <stop offset=".8" stop-color="#8118ff" />
          <stop offset="1" stop-color="#e4aaff" />
        </radialGradient>
        <radialGradient id="pet-star">
          <stop stop-color="#ffbc7e" />
          <stop offset=".45" stop-color="#ff59bc" />
          <stop offset="1" stop-color="#ed3bff" />
        </radialGradient>
        <filter id="pet-soft" x="-60%" y="-60%" width="220%" height="220%">
          <feGaussianBlur stdDeviation="5" />
        </filter>
        <path
          id="pet-shape"
          d="M23 77C17 43 63 3 98 7C128 9 124 31 147 34C172 37 189 57 179 82C173 94 199 98 190 128C183 149 161 151 140 148C118 145 121 175 90 179C48 184 55 140 42 143C6 150 -3 110 12 94Q24 82 23 77Z"
        />
        <clipPath id="pet-clip">
          <use href="#pet-shape" />
        </clipPath>
      </defs>
      <g class="k-float">
        <use href="#pet-shape" fill="url(#pet-body)" />
        <g clipPath="url(#pet-clip)">
          <use
            href="#pet-shape"
            fill="none"
            stroke="#edbfff"
            stroke-width="10"
            filter="url(#pet-soft)"
          />
          <path
            class="k-spark"
            d="M128 46L139 58L159 50L155 68L170 79L151 85L145 105L131 93L112 101L115 83L98 75L118 66L114 50Z"
            fill="url(#pet-star)"
            filter="url(#pet-soft)"
          />
        </g>
        <g
          stroke="#fff4d2"
          fill="none"
          stroke-width="10"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <path class="k-eye" d="M54 56Q43 69 52 84" />
          <path class="k-open" d="M82 55Q71 68 80 82" />
          <path class="k-wink" d="M85 55L70 68L85 78" />
          <path class="k-smile" d="M44 102Q64 117 89 96" />
        </g>
      </g>
    </svg>`;

// Keep the centre clear for the form, including tall recovery and MFA pages.
export const horizon = `<svg class="horizon" aria-hidden="true" viewBox="0 0 1600 850" preserveAspectRatio="none">
 <defs>
   <linearGradient id="iris" x1="0" x2="0.2" y1="0" y2="1">
     <stop stop-color="#a991ff"/><stop offset=".5" stop-color="#c5b3ff"/><stop offset="1" stop-color="#f8a6e2"/>
   </linearGradient>
   <linearGradient id="veil" x2="0" y2="1">
     <stop stop-color="#fff" stop-opacity=".85"/><stop offset=".5" stop-color="#b39eff" stop-opacity=".2"/><stop offset="1" stop-color="#996aff"/>
   </linearGradient>
   <linearGradient id="fade"><stop stop-color="white"/><stop offset=".43" stop-color="black"/><stop offset=".57" stop-color="black"/><stop offset="1" stop-color="white"/></linearGradient>
   <mask id="sides"><rect width="1600" height="850" fill="url(#fade)"/></mask>
   <path id="glint" d="M0 -10 Q1 -1 8 0 Q1 1 0 10 Q-1 1 -8 0 Q-1 -1 0 -10"/>
 </defs>
 <g mask="url(#sides)">
   <path fill="url(#iris)" opacity=".42" d="M0 416C325 778 460 459 794 855Q1240 840 1600 350V850H0Z"/>
   <path fill="url(#veil)" d="M0 499C208 792 519 478 823 912C1250 909 1255 463 1600 470V850H0Z"/>
   <path fill="url(#iris)" opacity=".65" d="M0 702C277 479 477 810 789 915C1228 813 1439 495 1600 583V850H0Z"/>
   <path fill="url(#veil)" d="M0 600C242 802 458 659 792 899C1106 926 1379 562 1600 688V850H0Z"/>
   <path fill="none" stroke="#fff" stroke-width="1.25" opacity=".8" d="M0 509C240 766 536 521 779 890M1600 493C1270 464 1270 874 836 902M0 733C296 485 415 842 730 860M1600 659C1412 582 1100 882 962 883"/>
 </g>
 <g fill="#ad86fa"><use href="#glint" x="202" y="406"/><use href="#glint" x="1360" y="314"/><circle cx="1450" cy="419" r="3"/><circle cx="267" cy="556" r="2.5"/></g>
 <g fill="white"><use href="#glint" x="112" y="665"/><use href="#glint" x="1472" y="617"/><use href="#glint" x="1303" y="716"/></g>
</svg>`;
