#!/usr/bin/env node
/**
 * Generates an Amber CRT Workstation GitHub Telemetry SVG (`assets/github-telemetry.svg`)
 * directly from GitHub's GraphQL API with zero external npm dependencies.
 *
 * Usage:
 *   GITHUB_TOKEN=$(gh auth token) node scripts/generate-github-telemetry.mjs
 */

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const USERNAME = process.env.GITHUB_USERNAME || "Bobogeng";
const TOKEN = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;

if (!TOKEN) {
  console.error("Missing GITHUB_TOKEN environment variable.");
  process.exit(1);
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_FILE = path.resolve(__dirname, "../assets/github-telemetry.svg");
const HEATMAP_FILE = path.resolve(__dirname, "../assets/contribution-heatmap.svg");

const MONO =
  "ui-monospace, SFMono-Regular, 'Cascadia Mono', 'JetBrains Mono', Menlo, Monaco, Consolas, monospace";

const QUERY = `
  query($login: String!) {
    user(login: $login) {
      login
      contributionsCollection {
        contributionCalendar {
          totalContributions
          weeks {
            contributionDays {
              date
              contributionCount
              weekday
            }
          }
        }
        totalCommitContributions
        totalPullRequestContributions
        totalIssueContributions
        restrictedContributionsCount
      }
      pullRequests(states: [OPEN, MERGED, CLOSED]) {
        totalCount
      }
      repositories(
        first: 100
        ownerAffiliations: OWNER
        isFork: false
        privacy: PUBLIC
        orderBy: { field: PUSHED_AT, direction: DESC }
      ) {
        totalCount
        nodes {
          name
          stargazerCount
          pushedAt
          primaryLanguage {
            name
          }
          languages(first: 10, orderBy: { field: SIZE, direction: DESC }) {
            edges {
              size
              node {
                name
              }
            }
          }
        }
      }
    }
  }
`;

function esc(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function fmtNum(n) {
  return new Intl.NumberFormat("en-US").format(n);
}

function crosshair(cx, cy) {
  return `<g><line x1="${cx}" y1="${cy - 5.5}" x2="${cx}" y2="${cy + 5.5}" stroke="rgba(245,240,230,0.44)" stroke-width="1"/><line x1="${cx - 5.5}" y1="${cy}" x2="${cx + 5.5}" y2="${cy}" stroke="rgba(245,240,230,0.44)" stroke-width="1"/><rect x="${cx - 1}" y="${cy - 1}" width="2" height="2" fill="#FF6600"/></g>`;
}

async function fetchTelemetry() {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${TOKEN}`,
      "Content-Type": "application/json",
      "User-Agent": "bobogeng-profile-telemetry",
    },
    body: JSON.stringify({ query: QUERY, variables: { login: USERNAME } }),
  });

  if (!res.ok) {
    throw new Error(`GitHub GraphQL HTTP ${res.status}: ${await res.text()}`);
  }

  const json = await res.json();
  if (json.errors?.length) {
    throw new Error(`GitHub GraphQL errors: ${JSON.stringify(json.errors)}`);
  }

  const user = json.data.user;
  const allRepos = user.repositories.nodes || [];
  const codeRepos = allRepos.filter((r) => r.name.toLowerCase() !== USERNAME.toLowerCase());
  const totalContributions =
    user.contributionsCollection?.contributionCalendar?.totalContributions ?? 0;
  const totalCommits =
    (user.contributionsCollection?.totalCommitContributions ?? 0) +
    (user.contributionsCollection?.restrictedContributionsCount ?? 0);
  const totalPrs = user.pullRequests?.totalCount ?? 0;
  const publicRepos = user.repositories.totalCount ?? allRepos.length;

  // Aggregate language byte sizes across non-fork owned public code repos
  const EXCLUDED_LANGS = new Set([
    "HTML",
    "CSS",
    "SCSS",
    "Less",
    "Makefile",
    "Procfile",
    "Batchfile",
    "Shell",
    "PowerShell",
    "Dockerfile",
    "Hack",
  ]);
  const langMap = new Map();
  for (const repo of codeRepos) {
    for (const edge of repo.languages?.edges || []) {
      const name = edge.node?.name;
      if (!name || EXCLUDED_LANGS.has(name)) continue;
      langMap.set(name, (langMap.get(name) || 0) + (edge.size || 0));
    }
  }

  // Fallback if all repos were excluded
  if (langMap.size === 0) {
    for (const repo of codeRepos) {
      for (const edge of repo.languages?.edges || []) {
        const name = edge.node?.name;
        if (!name) continue;
        langMap.set(name, (langMap.get(name) || 0) + (edge.size || 0));
      }
    }
  }

  const sortedLangs = [...langMap.entries()].sort((a, b) => b[1] - a[1]);
  const top6 = sortedLangs.slice(0, 6);
  const totalBytes = top6.reduce((sum, [, size]) => sum + size, 0) || 1;
  const languages = top6.map(([name, size]) => ({
    name,
    pct: Math.max(0.1, Math.round((size / totalBytes) * 1000) / 10),
    ratio: size / totalBytes,
  }));

  const latestRepo = codeRepos[0]
    ? {
        name: codeRepos[0].name,
        lang: codeRepos[0].primaryLanguage?.name || "Multi-Stack",
        pushed: (codeRepos[0].pushedAt || "").slice(0, 10),
      }
    : { name: "me", lang: "TypeScript", pushed: new Date().toISOString().slice(0, 10) };

  const calendarWeeks = user.contributionsCollection?.contributionCalendar?.weeks || [];

  return {
    totalContributions,
    totalCommits,
    publicRepos,
    totalPrs,
    languages,
    latestRepo,
    calendarWeeks,
    syncedDate: new Date().toISOString().slice(0, 10),
  };
}

function renderSvg(data) {
  const w = 1120;
  const h = 224;
  const pad = 10;
  const bx = pad;
  const by = pad;
  const bw = w - 2 * pad;
  const bh = h - 2 * pad;
  const hdrH = 36;

  // Left 2x2 counter grid (width: 472px)
  const leftX = bx + 18;
  const topY = by + hdrH + 16;
  const statW = 228;
  const statH = 66;
  const statGap = 12;

  const counters = [
    { code: "G-01 // 1Y ACTIVITY", val: fmtNum(data.totalContributions), unit: "CONTRIBUTIONS", accent: true },
    { code: "G-02 // 1Y COMMITS", val: fmtNum(data.totalCommits), unit: "COMMITS", accent: false },
    { code: "G-03 // SHIPPED CODE", val: fmtNum(data.totalPrs), unit: "PULL REQUESTS", accent: false },
    { code: "G-04 // REPOSITORIES", val: fmtNum(data.publicRepos), unit: "PUBLIC REPOS", accent: false },
  ];

  const countersSvg = counters
    .map((c, idx) => {
      const col = idx % 2;
      const row = Math.floor(idx / 2);
      const cx = leftX + col * (statW + statGap);
      const cy = topY + row * (statH + 12);
      const border = c.accent ? "rgba(255,102,0,0.48)" : "rgba(245,240,230,0.16)";
      const valFill = c.accent ? "#FF6600" : "#F5F0E6";
      return `
    <g>
      <rect x="${cx + 2}" y="${cy + 2}" width="${statW}" height="${statH}" fill="#060504"/>
      <rect x="${cx}" y="${cy}" width="${statW}" height="${statH}" fill="#181614" stroke="${border}" stroke-width="1"/>
      <text x="${cx + 14}" y="${cy + 20}" fill="#A69E92" font-family="${MONO}" font-size="9.5" letter-spacing="0.7">${c.code}</text>
      <rect x="${cx + statW - 18}" y="${cy + 13}" width="5" height="5" fill="${c.accent ? "#FF6600" : "rgba(245,240,230,0.35)"}"/>
      <text x="${cx + 14}" y="${cy + 50}" fill="${valFill}" font-family="${MONO}" font-size="25" font-weight="700">${esc(c.val)}</text>
      <text x="${cx + statW - 14}" y="${cy + 49}" text-anchor="end" fill="#CBC3B6" font-family="${MONO}" font-size="9.5" letter-spacing="0.5">${c.unit}</text>
    </g>`;
    })
    .join("");

  // Right panel: Segmented LED Language Distribution + Latest Active Repo
  const rightX = leftX + statW * 2 + statGap + 18;
  const rightW = bx + bw - 18 - rightX;
  const rightH = statH * 2 + 12;

  const PALETTE = ["#FF6600", "#F5F0E6", "#4CC38A", "#D99B52", "#A69E92", "#6E6860"];
  const barX = rightX + 16;
  const barY = topY + 42;
  const barW = rightW - 32; // 546px exact
  const barH = 14;

  // Exact discrete LED cell grid inside recessed bezel:
  // 2px symmetrical inset -> 542px inner width = 68 cells * 6px + 67 gaps * 2px = 542px
  const totalCells = 68;
  const cellW = 6;
  const cellGap = 2;
  const cellH = barH - 4;
  const innerX = barX + 2;
  const innerY = barY + 2;

  // Allocate exact integer LED cells per language (min 1 cell each, exact sum === totalCells)
  const rawCounts = data.languages.map((lang) => Math.max(1, lang.ratio * totalCells));
  const counts = rawCounts.map((v) => Math.floor(v));
  let diff = totalCells - counts.reduce((a, b) => a + b, 0);
  if (diff > 0) {
    const order = rawCounts
      .map((v, i) => ({ i, rem: v - Math.floor(v) }))
      .sort((a, b) => b.rem - a.rem);
    for (let k = 0; k < diff; k++) counts[order[k % order.length].i] += 1;
  } else if (diff < 0) {
    const order = counts
      .map((c, i) => ({ i, c }))
      .sort((a, b) => b.c - a.c);
    let k = 0;
    while (diff < 0 && k < 200) {
      const idx = order[k % order.length].i;
      if (counts[idx] > 1) {
        counts[idx] -= 1;
        diff += 1;
      }
      k += 1;
    }
  }

  const ledCells = [];
  let cellIdx = 0;
  data.languages.forEach((_, langIdx) => {
    const fill = PALETTE[langIdx % PALETTE.length];
    for (let c = 0; c < counts[langIdx]; c++) {
      const cx = innerX + cellIdx * (cellW + cellGap);
      ledCells.push(`<rect x="${cx}" y="${innerY}" width="${cellW}" height="${cellH}" fill="${fill}" shape-rendering="crispEdges"/>`);
      cellIdx += 1;
    }
  });
  const segRects = ledCells.join("");

  // 3 balanced legend columns spanning exact barW (546px): 3 * 166px + 2 * 24px = 546px
  const legendCols = 3;
  const colGap = 24;
  const colW = Math.floor((barW - colGap * (legendCols - 1)) / legendCols);
  const legendSvg = data.languages
    .map((lang, i) => {
      const col = i % legendCols;
      const row = Math.floor(i / legendCols);
      const lx = barX + col * (colW + colGap);
      const ly = barY + 34 + row * 22;
      const fill = PALETTE[i % PALETTE.length];
      return `
      <rect x="${lx}" y="${ly - 7}" width="7" height="7" fill="${fill}"/>
      <text x="${lx + 13}" y="${ly}" fill="#F5F0E6" font-family="${MONO}" font-size="10.5">${esc(lang.name)}</text>
      <text x="${lx + colW}" y="${ly}" text-anchor="end" fill="#A69E92" font-family="${MONO}" font-size="10">${lang.pct.toFixed(1)}%</text>`;
    })
    .join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" fill="none" role="img" aria-label="Bobogeng Live GitHub Telemetry">
  <style>
    .outer-bg { fill: #0B0A09; }
    .chassis-frame { fill: #11100E; stroke: rgba(245,240,230,0.16); }
    @media (prefers-color-scheme: light) {
      .outer-bg { fill: transparent; }
      .chassis-frame { fill: #11100E; stroke: #2B2723; }
    }
    @keyframes sync-pulse {
      0%, 100% { opacity: 1; }
      50% { opacity: 0.35; }
    }
    @keyframes beam-sweep {
      0% { transform: translateX(-260px); opacity: 0; }
      12% { opacity: 0.75; }
      88% { opacity: 0.75; }
      100% { transform: translateX(1160px); opacity: 0; }
    }
    .sync-led { animation: sync-pulse 2.4s ease-in-out infinite; }
    .hdr-beam { animation: beam-sweep 7s linear infinite; }
    @media (prefers-reduced-motion: reduce) {
      .sync-led, .hdr-beam { animation: none; }
    }
  </style>
  <defs>
    <clipPath id="gtHdrClip"><rect x="${bx}" y="${by}" width="${bw}" height="${hdrH}"/></clipPath>
    <pattern id="gtHatch" width="14" height="14" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
      <line x1="0" y1="0" x2="0" y2="14" stroke="rgba(245,240,230,0.05)" stroke-width="1"/>
    </pattern>
    <pattern id="gtTicks" width="12" height="6" patternUnits="userSpaceOnUse">
      <rect x="5" y="0" width="1" height="6" fill="rgba(245,240,230,0.16)"/>
    </pattern>
    <linearGradient id="gtBeam" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#FF6600" stop-opacity="0"/>
      <stop offset="50%" stop-color="#FF6600" stop-opacity="0.95"/>
      <stop offset="100%" stop-color="#FF6600" stop-opacity="0"/>
    </linearGradient>
  </defs>

  <rect width="${w}" height="${h}" class="outer-bg"/>
  <rect x="${bx}" y="${by}" width="${bw}" height="${bh}" class="chassis-frame" stroke-width="1"/>
  <rect x="${bx}" y="${by}" width="${bw}" height="${hdrH}" fill="#0B0A09"/>
  <rect x="${bx}" y="${by}" width="${bw}" height="${hdrH}" fill="url(#gtHatch)"/>
  <g clip-path="url(#gtHdrClip)">
    <rect x="0" y="${by + hdrH - 1.5}" width="220" height="1.5" fill="url(#gtBeam)" class="hdr-beam"/>
  </g>
  <line x1="${bx}" y1="${by + hdrH}" x2="${bx + bw}" y2="${by + hdrH}" stroke="rgba(245,240,230,0.14)" stroke-width="1"/>

  <rect x="${bx + 18}" y="${by + 15}" width="7" height="7" fill="#4CC38A" class="sync-led"/>
  <text x="${bx + 34}" y="${by + 22}" fill="#F5F0E6" font-family="${MONO}" font-size="11.5" font-weight="600" letter-spacing="0.8">LIVE TELEMETRY // GITHUB.COM/${esc(USERNAME.toUpperCase())}</text>
  <text x="${bx + bw - 48}" y="${by + 22}" text-anchor="end" fill="#A69E92" font-family="${MONO}" font-size="10.5" letter-spacing="0.7">SYNCED ${esc(data.syncedDate)} · GITHUB ACTIONS</text>
  <rect x="${bx + bw - 34}" y="${by + 12}" width="1" height="12" fill="rgba(245,240,230,0.4)"/>
  <rect x="${bx + bw - 29}" y="${by + 12}" width="1" height="12" fill="rgba(245,240,230,0.4)"/>
  <rect x="${bx + bw - 24}" y="${by + 12}" width="1" height="12" fill="rgba(245,240,230,0.4)"/>

  ${countersSvg}

  <g>
    <rect x="${rightX + 2}" y="${topY + 2}" width="${rightW}" height="${rightH}" fill="#060504"/>
    <rect x="${rightX}" y="${topY}" width="${rightW}" height="${rightH}" fill="#181614" stroke="rgba(245,240,230,0.16)" stroke-width="1"/>
    <rect x="${rightX}" y="${topY}" width="${rightW}" height="28" fill="#0B0A09"/>
    <line x1="${rightX}" y1="${topY + 28}" x2="${rightX + rightW}" y2="${topY + 28}" stroke="rgba(245,240,230,0.12)" stroke-width="1"/>
    <rect x="${rightX + 14}" y="${topY + 11}" width="6" height="6" fill="#FF6600"/>
    <text x="${rightX + 27}" y="${topY + 18}" fill="#F5F0E6" font-family="${MONO}" font-size="10.5" font-weight="600" letter-spacing="0.6">LANGUAGE DISTRIBUTION // SEGMENTED VU</text>
    <text x="${rightX + rightW - 14}" y="${topY + 18}" text-anchor="end" fill="#A69E92" font-family="${MONO}" font-size="9.5">OWNED PUBLIC REPOS</text>

    <rect x="${barX}" y="${barY}" width="${barW}" height="${barH}" fill="#0B0A09" stroke="rgba(245,240,230,0.16)" stroke-width="1" shape-rendering="crispEdges"/>
    ${segRects}
    ${legendSvg}

    <line x1="${rightX + 16}" y1="${topY + rightH - 27}" x2="${rightX + rightW - 16}" y2="${topY + rightH - 27}" stroke="rgba(245,240,230,0.1)" stroke-dasharray="3 3"/>
    <text x="${rightX + 16}" y="${topY + rightH - 10}" fill="#A69E92" font-family="${MONO}" font-size="10">LATEST PUSH:</text>
    <text x="${rightX + 96}" y="${topY + rightH - 10}" fill="#FF6600" font-family="${MONO}" font-size="10.5" font-weight="600">${esc(USERNAME)}/${esc(data.latestRepo.name)}</text>
    <text x="${rightX + rightW - 16}" y="${topY + rightH - 10}" text-anchor="end" fill="#A69E92" font-family="${MONO}" font-size="10">${esc(data.latestRepo.lang)} · ${esc(data.latestRepo.pushed)}</text>
  </g>

  <line x1="${bx}" y1="${by + bh - 8}" x2="${bx + bw}" y2="${by + bh - 8}" stroke="rgba(245,240,230,0.12)" stroke-width="1"/>
  <rect x="${bx + 1}" y="${by + bh - 7}" width="${bw - 2}" height="6" fill="#0B0A09"/>
  <rect x="${bx + 1}" y="${by + bh - 7}" width="${bw - 2}" height="6" fill="url(#gtTicks)"/>

  ${crosshair(bx, by)}
  ${crosshair(bx + bw, by)}
  ${crosshair(bx, by + bh)}
  ${crosshair(bx + bw, by + bh)}
</svg>
`;
}

function renderHeatmapSvg(data) {
  const w = 1120;
  const h = 250;
  const pad = 10;
  const bx = pad;
  const by = pad;
  const bw = w - 2 * pad;
  const bh = h - 2 * pad;
  const hdrH = 36;

  const weeks = (data.calendarWeeks || []).slice(-53);
  const allDays = weeks.flatMap((wk) => wk.contributionDays || []);

  // Compute real longest streak, current streak, and peak day
  let longestStreak = 0;
  let running = 0;
  let peakCount = 0;
  let peakDate = "";
  for (const d of allDays) {
    const c = d.contributionCount || 0;
    if (c > peakCount) {
      peakCount = c;
      peakDate = d.date;
    }
    if (c > 0) {
      running += 1;
      if (running > longestStreak) longestStreak = running;
    } else {
      running = 0;
    }
  }
  let currentStreak = 0;
  for (let i = allDays.length - 1; i >= 0; i--) {
    const c = allDays[i].contributionCount || 0;
    if (c > 0) {
      currentStreak += 1;
    } else if (i === allDays.length - 1) {
      // Allow today to still be 0 if user hasn't pushed yet today
      continue;
    } else {
      break;
    }
  }

  const HEAT_COLORS = ["#181614", "#4D2006", "#8A3804", "#CC5200", "#FF6600"];
  function heatColor(count) {
    if (count <= 0) return HEAT_COLORS[0];
    if (count <= 2) return HEAT_COLORS[1];
    if (count <= 5) return HEAT_COLORS[2];
    if (count <= 10) return HEAT_COLORS[3];
    return HEAT_COLORS[4];
  }

  const cellW = 15;
  const cellH = 12;
  const gapX = 4;
  const gapY = 3;
  const gridX = bx + 78; // 88px -> 53 weeks * 19 - 4 = 1003px -> ends at 1091px (flush with cards!)
  const gridY = by + hdrH + 30; // 76px
  const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

  const monthLabels = [];
  let lastMonth = -1;
  const cells = [];

  weeks.forEach((wk, wi) => {
    const wx = gridX + wi * (cellW + gapX);
    const firstDay = (wk.contributionDays || [])[0];
    if (firstDay?.date) {
      const m = Number(firstDay.date.slice(5, 7)) - 1;
      if (m !== lastMonth && wi < weeks.length - 1) {
        if (wi > 0 || Number(firstDay.date.slice(8, 10)) <= 14) {
          monthLabels.push(
            `<text x="${wx}" y="${gridY - 10}" fill="#A69E92" font-family="${MONO}" font-size="9.5" letter-spacing="0.6">${MONTHS[m]}</text>`
          );
          lastMonth = m;
        }
      }
    }

    for (const day of wk.contributionDays || []) {
      const wy = gridY + day.weekday * (cellH + gapY);
      const count = day.contributionCount || 0;
      const fill = heatColor(count);
      const stroke = count > 0 ? "none" : "rgba(245,240,230,0.06)";
      cells.push(
        `<rect x="${wx}" y="${wy}" width="${cellW}" height="${cellH}" fill="${fill}"${stroke !== "none" ? ` stroke="${stroke}" stroke-width="0.75"` : ""} shape-rendering="crispEdges"/>`
      );
    }
  });

  const gridEndX = gridX + weeks.length * (cellW + gapX) - gapX;
  const dividerY = gridY + 7 * (cellH + gapY) + 10;
  const footerY = dividerY + 21;

  // Legend blocks aligned flush right to gridEndX
  const legendStartX = gridEndX - 134;
  const legendSquares = HEAT_COLORS.map((c, idx) => {
    const lx = legendStartX + 34 + idx * 14;
    return `<rect x="${lx}" y="${footerY - 9}" width="10" height="10" fill="${c}" stroke="rgba(245,240,230,0.16)" stroke-width="0.75" shape-rendering="crispEdges"/>`;
  }).join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" fill="none" role="img" aria-label="Bobogeng 52-Week Amber CRT Contribution Heatmap">
  <style>
    .outer-bg { fill: #0B0A09; }
    .chassis-frame { fill: #11100E; stroke: rgba(245,240,230,0.16); }
    @media (prefers-color-scheme: light) {
      .outer-bg { fill: transparent; }
      .chassis-frame { fill: #11100E; stroke: #2B2723; }
    }
    @keyframes hm-beam {
      0% { transform: translateX(-260px); opacity: 0; }
      12% { opacity: 0.7; }
      88% { opacity: 0.7; }
      100% { transform: translateX(1160px); opacity: 0; }
    }
    .hm-beam { animation: hm-beam 8s linear infinite; }
    @media (prefers-reduced-motion: reduce) {
      .hm-beam { animation: none; }
    }
  </style>
  <defs>
    <clipPath id="hmHdrClip"><rect x="${bx}" y="${by}" width="${bw}" height="${hdrH}"/></clipPath>
    <pattern id="hmHatch" width="14" height="14" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
      <line x1="0" y1="0" x2="0" y2="14" stroke="rgba(245,240,230,0.05)" stroke-width="1"/>
    </pattern>
    <pattern id="hmTicks" width="12" height="6" patternUnits="userSpaceOnUse">
      <rect x="5" y="0" width="1" height="6" fill="rgba(245,240,230,0.16)"/>
    </pattern>
    <linearGradient id="hmGrad" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#FF6600" stop-opacity="0"/>
      <stop offset="50%" stop-color="#FF6600" stop-opacity="0.9"/>
      <stop offset="100%" stop-color="#FF6600" stop-opacity="0"/>
    </linearGradient>
  </defs>

  <rect width="${w}" height="${h}" class="outer-bg"/>
  <rect x="${bx}" y="${by}" width="${bw}" height="${bh}" class="chassis-frame" stroke-width="1"/>
  <rect x="${bx}" y="${by}" width="${bw}" height="${hdrH}" fill="#0B0A09"/>
  <rect x="${bx}" y="${by}" width="${bw}" height="${hdrH}" fill="url(#hmHatch)"/>
  <g clip-path="url(#hmHdrClip)">
    <rect x="0" y="${by + hdrH - 1.5}" width="220" height="1.5" fill="url(#hmGrad)" class="hm-beam"/>
  </g>
  <line x1="${bx}" y1="${by + hdrH}" x2="${bx + bw}" y2="${by + hdrH}" stroke="rgba(245,240,230,0.14)" stroke-width="1"/>

  <rect x="${bx + 18}" y="${by + 15}" width="7" height="7" fill="#FF6600"/>
  <text x="${bx + 34}" y="${by + 22}" fill="#F5F0E6" font-family="${MONO}" font-size="11.5" font-weight="600" letter-spacing="0.8">CONTRIBUTION MATRIX // 52-WEEK ACTIVITY LOG</text>
  <text x="${bx + bw - 48}" y="${by + 22}" text-anchor="end" fill="#A69E92" font-family="${MONO}" font-size="10.5" letter-spacing="0.7">${esc(fmtNum(data.totalContributions))} EVENTS · 365 DAYS</text>
  <rect x="${bx + bw - 34}" y="${by + 12}" width="1" height="12" fill="rgba(245,240,230,0.4)"/>
  <rect x="${bx + bw - 29}" y="${by + 12}" width="1" height="12" fill="rgba(245,240,230,0.4)"/>
  <rect x="${bx + bw - 24}" y="${by + 12}" width="1" height="12" fill="rgba(245,240,230,0.4)"/>

  ${monthLabels.join("")}
  <text x="${bx + 28}" y="${gridY + 1 * (cellH + gapY) + 9}" fill="#A69E92" font-family="${MONO}" font-size="9.5">MON</text>
  <text x="${bx + 28}" y="${gridY + 3 * (cellH + gapY) + 9}" fill="#A69E92" font-family="${MONO}" font-size="9.5">WED</text>
  <text x="${bx + 28}" y="${gridY + 5 * (cellH + gapY) + 9}" fill="#A69E92" font-family="${MONO}" font-size="9.5">FRI</text>

  ${cells.join("")}

  <line x1="${bx + 28}" y1="${dividerY}" x2="${gridEndX}" y2="${dividerY}" stroke="rgba(245,240,230,0.1)" stroke-dasharray="3 3"/>
  <text x="${bx + 28}" y="${footerY}" fill="#A69E92" font-family="${MONO}" font-size="10">STREAK: <tspan fill="#FF6600" font-size="10.5" font-weight="600">${currentStreak}d CURRENT</tspan>  ·  <tspan fill="#F5F0E6" font-size="10.5">${longestStreak}d LONGEST</tspan>  ·  PEAK DAY: <tspan fill="#4CC38A" font-size="10.5" font-weight="600">${peakCount} EVENTS</tspan> (${esc(peakDate)})</text>

  <text x="${legendStartX}" y="${footerY}" fill="#A69E92" font-family="${MONO}" font-size="9.5">LESS</text>
  ${legendSquares}
  <text x="${gridEndX}" y="${footerY}" text-anchor="end" fill="#A69E92" font-family="${MONO}" font-size="9.5">MORE</text>

  <line x1="${bx}" y1="${by + bh - 8}" x2="${bx + bw}" y2="${by + bh - 8}" stroke="rgba(245,240,230,0.12)" stroke-width="1"/>
  <rect x="${bx + 1}" y="${by + bh - 7}" width="${bw - 2}" height="6" fill="#0B0A09"/>
  <rect x="${bx + 1}" y="${by + bh - 7}" width="${bw - 2}" height="6" fill="url(#hmTicks)"/>

  ${crosshair(bx, by)}
  ${crosshair(bx + bw, by)}
  ${crosshair(bx, by + bh)}
  ${crosshair(bx + bw, by + bh)}
</svg>
`;
}

const data = await fetchTelemetry();
mkdirSync(path.dirname(OUT_FILE), { recursive: true });
writeFileSync(OUT_FILE, renderSvg(data), "utf8");
writeFileSync(HEATMAP_FILE, renderHeatmapSvg(data), "utf8");
console.log("Generated", OUT_FILE, "and", HEATMAP_FILE, {
  totalContributions: data.totalContributions,
  totalCommits: data.totalCommits,
  publicRepos: data.publicRepos,
  totalPrs: data.totalPrs,
  weeks: data.calendarWeeks.length,
  latestRepo: data.latestRepo,
});
