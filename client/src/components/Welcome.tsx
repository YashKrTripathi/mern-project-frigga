import { ArrowUpRight, GitBranch, Search, Files, Waypoints } from 'lucide-react';

function Stack() {
  return (
    <svg className="stack" viewBox="0 0 360 315" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="pane" x1="0" y1="0" x2="1" y2="1">
          <stop stopColor="#c4bcff" />
          <stop offset=".42" stopColor="#8463fa" />
          <stop offset="1" stopColor="#322279" />
        </linearGradient>
        <linearGradient id="rim">
          <stop stopColor="#64edff" />
          <stop offset=".47" stopColor="#eceaff" />
          <stop offset="1" stopColor="#ab81ff" />
        </linearGradient>
        <pattern id="mesh" width="26" height="14" patternUnits="userSpaceOnUse">
          <path d="M0 7 13 0 26 7 13 14Z" stroke="white" strokeOpacity=".16" strokeWidth=".6" />
        </pattern>
        <path
          id="plate"
          d="M61 102Q53 97 61 92L170 33Q180 28 190 33L299 92Q307 97 299 102L190 161Q180 166 170 161Z"
        />
      </defs>
      <g stroke="#9284f9" strokeDasharray="3 5" opacity=".8">
        <path d="M58 97V208M180 33V153M302 97V208M180 165V275M5 127l53-30M302 97l53-30M180 274l55 30" />
      </g>
      {[112, 56, 0].map((y, i) => (
        <g key={y} transform={'translate(0 ' + y + ')'}>
          <use href="#plate" y="7" fill="#332669" stroke="#9576ff" />
          <use
            href="#plate"
            fill="url(#pane)"
            fillOpacity={i === 2 ? 0.98 : 0.62}
            stroke="url(#rim)"
            strokeWidth="1.6"
          />
          <use href="#plate" fill="url(#mesh)" />
          <circle cx="58" cy="97" r="3" fill="#a9ffff" />
          <circle cx="302" cy="97" r="3" fill="#fff" />
        </g>
      ))}
      <g stroke="white" strokeWidth="7" strokeLinecap="round" strokeLinejoin="round">
        <path d="M159 83l-27 14 27 14M201 83l27 14-27 14M191 76l-22 42" />
      </g>
      {[
        [34, 67],
        [264, 35],
        [305, 245],
        [93, 261],
        [36, 182]
      ].map(([x, y]) => (
        <path
          key={x}
          transform={'translate(' + x + ' ' + y + ')'}
          d="M-5 0H5M0-5V5"
          stroke="#c7c3ff"
          strokeWidth="2"
        />
      ))}
    </svg>
  );
}

const prompts = [
  [Waypoints, 'Architecture', 'How do the main modules fit together?'],
  [Search, 'Code search', 'Where are requests validated?'],
  [Files, 'Getting started', 'How do I run this project locally?']
] as const;

export function Suggestions({ choose }: { choose: (value: string) => void }) {
  return (
    <div className="prompts">
      {prompts.map(([Icon, title, question]) => (
        <button key={title} onClick={() => choose(question)}>
          <Icon size={20} />
          <strong>{title}</strong>
          <span>{question}</span>
          <ArrowUpRight size={15} />
        </button>
      ))}
    </div>
  );
}

export function Welcome({ onChoose }: { onChoose: (value: string) => void }) {
  return (
    <>
      <section className="hero">
        <Stack />
        <div>
          <p className="eyebrow">
            <GitBranch size={15} /> Code explorer
          </p>
          <h2>
            Ask your
            <br />
            <em>codebase.</em>
          </h2>
          <p>Get answers grounded in your repository, with citations down to the line.</p>
        </div>
      </section>
      <div className="examples">
        <h3>Try a public repository</h3>
        <div>
          {['expressjs/express', 'sindresorhus/slugify', 'sindresorhus/escape-string-regexp'].map((name) => (
            <button key={name} onClick={() => onChoose('https://github.com/' + name)}>
              <GitBranch size={14} />
              {name}
            </button>
          ))}
        </div>
      </div>
    </>
  );
}
