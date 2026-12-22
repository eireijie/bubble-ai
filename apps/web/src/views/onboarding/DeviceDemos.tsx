import type { ReactNode } from "react";
import "./demos.css";

/**
 * What an agent can do on your computer, drawn as the real thing (2026-12-06, owner: "an actual
 * view… a Chromium browser, a file browser actually looking at the screen and clicking"): a laptop's
 * desktop with a browser, Finder, Preview and Terminal, and the agent's own cursor, name tag and all.
 * Each is one 3.5s loop; coordinates are the 440×250 screen's.
 */

const Menu = ({ app }: { app: string }) => (
  <span className="dx-menu">
    <svg viewBox="0 0 12 14" className="dx-apple" aria-hidden>
      <path d="M8.2 3.2c.5-.6.8-1.4.7-2.2-.7 0-1.5.5-2 1.1-.4.5-.8 1.3-.7 2.1.8 0 1.5-.4 2-1zM11 10.2c-.3.7-.5 1-.9 1.6-.6.9-1.4 1.9-2.4 1.9-.9 0-1.1-.6-2.3-.6s-1.5.6-2.4.6C1.9 13.7 1.1 12.8.5 11.9-.9 9.4.3 5.3 2.8 5.3c.9 0 1.6.6 2.4.6.8 0 1.3-.6 2.4-.6.9 0 1.8.5 2.4 1.3-2.1 1.2-1.8 4.2 1 3.6z" fill="currentColor" />
    </svg>
    <b>{app}</b>
    <span>File</span>
    <span>Edit</span>
    <span>View</span>
    <span className="dx-clock">Fri 6:41 PM</span>
  </span>
);

const Dock = () => (
  <span className="dx-dock">
    <i className="d1" />
    <i className="d2" />
    <i className="d3" />
    <i className="d4" />
    <i className="d5" />
    <i className="d6" />
  </span>
);

const Lights = () => (
  <span className="dx-lights">
    <b />
    <b />
    <b />
  </span>
);

/** The agent's cursor: a pointer with its name on it, like a second person on the computer. */
const Pointer = ({ name, className }: { name: string; className: string }) => (
  <span className={`dx-ptr ${className}`}>
    <svg viewBox="0 0 14 20" aria-hidden>
      <path d="M1 1v15l4-3.6 2.6 6 2.4-1-2.5-5.8H13z" fill="#111" stroke="#fff" strokeWidth="1.3" strokeLinejoin="round" />
    </svg>
    <span className="dx-tag">{name}</span>
  </span>
);

const Browser = ({ url, title, children }: { url: string; title: string; children: ReactNode }) => (
  <span className="dx-win dx-chrome">
    <span className="dx-tabs">
      <Lights />
      <span className="dx-tab">
        <i className="dx-fav" />
        {title}
        <span className="dx-x">×</span>
      </span>
      <span className="dx-plus">+</span>
    </span>
    <span className="dx-bar">
      <span className="dx-nav">‹ ›</span>
      <span className="dx-omni">
        <svg viewBox="0 0 10 12" aria-hidden>
          <path d="M2.5 5V3.5a2.5 2.5 0 015 0V5M1.5 5h7v6h-7z" fill="none" stroke="currentColor" strokeWidth="1.2" />
        </svg>
        {url}
      </span>
    </span>
    <span className="dx-page">{children}</span>
  </span>
);

export function SeeDemo({ name }: { name: string }) {
  return (
    <span className="dx-screen dx-see">
      <Menu app="Chrome" />
      <Browser url="bistrolumen.com" title="Bistro Lumen">
        <span className="dx-hero" />
        <span className="dx-info">
          <span className="dx-h1 dx-l dx-l1" data-l="Name">
            Bistro Lumen
          </span>
          <span className="dx-sub dx-l dx-l2" data-l="Open">
            Open today · 5 – 11 pm
          </span>
          <span className="dx-sub dx-l dx-l3" data-l="Rating">
            ★ 4.8 · 1,204 reviews
          </span>
          <span className="dx-menuitems dx-l dx-l4" data-l="Prices">
            <span>
              Roast chicken <b>$24</b>
            </span>
            <span>
              Mushroom risotto <b>$19</b>
            </span>
            <span>
              Lemon tart <b>$9</b>
            </span>
          </span>
        </span>
      </Browser>
      <span className="dx-eye">{name} is reading this page</span>
      <Dock />
    </span>
  );
}

export function DoDemo({ name }: { name: string }) {
  return (
    <span className="dx-screen dx-do">
      <Menu app="Chrome" />
      <Browser url="bistrolumen.com/reserve" title="Reserve · Bistro Lumen">
        <span className="dx-h1 dx-at" style={{ left: 18, top: 14 }}>
          Reserve a table
        </span>
        <span className="dx-sub dx-at" style={{ left: 18, top: 32 }}>
          Bistro Lumen · Tonight
        </span>
        <span className="dx-field">
          <span className="dx-typed">Fri 7:00 pm · 2 guests</span>
          <span className="dx-caret" />
        </span>
        <span className="dx-reserve">
          <span className="dx-r1">Reserve</span>
          <span className="dx-r2">Booked ✓</span>
        </span>
        <span className="dx-booked">✓ Table for 2, Friday at 7:00 pm. Confirmation sent.</span>
        <span className="dx-cards">
          <i />
          <i />
          <i />
        </span>
      </Browser>
      <Pointer name={name} className="dx-do-ptr" />
      <Dock />
    </span>
  );
}

const FILES = [
  { n: "Invoice-Nov.pdf", c: "pdf" },
  { n: "Trip plan.docx", c: "doc" },
  { n: "Budget.xlsx", c: "xls" },
  { n: "notes.txt", c: "txt" },
];

export function FilesDemo({ name }: { name: string }) {
  return (
    <span className="dx-screen dx-files">
      <Menu app="Finder" />
      <span className="dx-win dx-finder">
        <span className="dx-ftitle">
          <Lights />
          <b>Documents</b>
        </span>
        <span className="dx-side">
          <i>Favorites</i>
          <span>Recents</span>
          <span>Desktop</span>
          <span className="on">Documents</span>
          <span>Downloads</span>
        </span>
        <span className="dx-grid">
          {FILES.map((f, i) => (
            <span key={f.n} className={i === 0 ? "dx-file dx-pick" : "dx-file"}>
              <i className={`dx-doc ${f.c}`}>{f.c === "pdf" ? "PDF" : null}</i>
              <span>{f.n}</span>
            </span>
          ))}
        </span>
      </span>
      <span className="dx-win dx-preview">
        <span className="dx-ftitle">
          <Lights />
          <b>Invoice-Nov.pdf</b>
        </span>
        <span className="dx-paper">
          <b className="dx-inv">INVOICE</b>
          <span className="dx-row r1">
            Design work <b>$900</b>
          </span>
          <span className="dx-row r2">
            Hosting, 12 months <b>$340</b>
          </span>
          <span className="dx-row r3 dx-total">
            Total due Dec 15 <b>$1,240</b>
          </span>
        </span>
      </span>
      <Pointer name={name} className="dx-files-ptr" />
      <Dock />
    </span>
  );
}

export function CodeDemo() {
  return (
    <span className="dx-screen dx-code">
      <Menu app="Terminal" />
      <span className="dx-win dx-term">
        <span className="dx-ftitle">
          <Lights />
          <b>app — zsh</b>
        </span>
        <span className="dx-tty">
          <span className="dx-cmd">
            <em>~/app $</em> <span className="dx-cmdt">npm test</span>
          </span>
          <span className="dx-o o1">&gt; vitest run</span>
          <span className="dx-o o2">
            <i>✓</i> src/auth.test.ts (4)
          </span>
          <span className="dx-o o3">
            <i>✓</i> src/chat.test.ts (5)
          </span>
          <span className="dx-o o4">
            <i>✓</i> src/files.test.ts (3)
          </span>
          <span className="dx-o o5 dx-pass">Tests 12 passed (12)</span>
          <span className="dx-o o6">
            <em>~/app $</em> <span className="dx-blink" />
          </span>
        </span>
      </span>
      <Dock />
    </span>
  );
}
