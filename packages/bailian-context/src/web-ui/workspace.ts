export const style = String.raw`
#review-console {overflow-wrap:anywhere;min-width:0}
#review-console details {border-top:1px solid var(--border);padding:14px 0}
#review-console summary {cursor:pointer;line-height:1.7}
#review-console p,#policy-controls p {line-height:1.65}
#review-console small,#policy-controls small {color:var(--muted)}
#review-console .actions {display:flex;gap:8px;flex-wrap:wrap;margin:12px 0}
#review-console button,#policy-controls button {min-height:34px}
#policy-controls select {max-width:100%;min-width:0}
#review-console .review-counts {display:grid;grid-template-columns:repeat(auto-fit,minmax(100px,1fr));gap:10px;margin:16px 0}
#review-console .review-counts span {background:var(--soft);border-radius:10px;padding:12px}
#review-console .review-counts b {display:block;font-size:22px}
#policy-controls .policy-row {
  display:flex;align-items:center;flex-wrap:wrap;gap:12px;padding:12px 0;
  border-bottom:1px solid var(--border);overflow-wrap:anywhere;
}
#policy-controls .policy-row strong {flex:1 1 170px}
#policy-controls label {display:inline-flex;align-items:center;gap:5px}
#policy-controls small {flex-basis:100%;color:var(--muted)}
#policy-controls input,#review-console input {accent-color:var(--accent)}
#policy-controls textarea {width:100%;background:var(--card);color:var(--fg);font:inherit;border:1px solid var(--border);border-radius:10px;padding:10px;resize:vertical}
@media(max-width:600px){#policy-controls .policy-row strong{flex-basis:100%}#review-console .review-counts{grid-template-columns:repeat(2,minmax(0,1fr))}}
#host-access label {
  display: inline-flex;
  gap: 8px;
  align-items: center;
  margin: 4px 14px 12px 0;
}
#host-access button + button { margin-left: 8px; }
@media (max-width: 600px) {
  #host-access label { display: flex; justify-content: space-between; margin-right: 0; }
  #host-access select { width: 52%; }
}
html:root {
  --accent: #146b59;
  --bg: #f6f8f8;
  --fg: #182828;
  --muted: #607174;
  --border: #dfe7e6;
  --card: white;
  --soft: #e1f1eb;
  color-scheme: light;
}
html:root[data-theme="dark"] {
  --bg: #111617;
  --card: #192021;
  --fg: #e8f1f0;
  --muted: #a2b4b5;
  --border: #303b3d;
  --accent: #70dec2;
  --soft: #193a33;
  color-scheme: dark;
}
body {
  line-height: 1.6;
  overflow-wrap: anywhere;
  font-variant-numeric: tabular-nums;
}
button,
input,
select,
dialog {
  font: inherit;
  color: inherit;
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: 9px;
  padding: 7px 12px;
  max-width: 100%;
}
button,
summary {
  cursor: pointer;
}
button:hover,
summary:hover,
.mem-item:hover {
  background: var(--soft);
}
button:disabled {
  opacity: 0.55;
  cursor: default;
}
:focus-visible {
  outline: 3px solid #589dd5;
  outline-offset: 2px;
}
nav {
  position: fixed;
  inset: 0 auto 0 0;
  width: 215px;
  padding: 30px 17px 22px;
  display: flex;
  flex-direction: column;
  flex-wrap: nowrap;
  background: var(--card);
  border-right: 1px solid var(--border);
  z-index: 5;
  overflow: auto;
}
nav b {
  display: flex;
  align-items: center;
  gap: 9px;
  font: 700 26px system-ui;
  letter-spacing: -1px;
  padding: 0 12px 32px;
}
svg {
  width: 19px;
  height: 19px;
  vertical-align: middle;
  flex: none;
}
nav b svg {
  background: #126c58;
  color: white;
  border-radius: 11px;
  width: 34px;
  height: 34px;
  padding: 5px;
}
nav button {
  border: none;
  display: flex;
  align-items: center;
  gap: 13px;
  padding: 12px 15px;
  color: var(--muted);
  font-weight: 500;
}
nav button.active,
#sub button.active {
  color: var(--accent);
  background: var(--soft);
  font-weight: 650;
}
nav #policy {
  display: block;
  color: var(--accent);
  text-decoration: none;
  font-size: 14px;
  margin: 5px 0;
}
nav small {
  margin-top: auto;
  padding: 16px 10px 0;
  color: var(--muted);
}
header,
main {
  margin-left: 215px;
  padding: 0 5vw;
  background: none;
  border: 0;
}
header {
  padding-top: 30px;
  gap: 12px;
}
main {
  padding-bottom: 56px;
  max-width: 1440px;
}
h1 {
  font-size: 29px;
  letter-spacing: -0.7px;
  margin: 30px 0 19px;
}
h2 {
  font-size: 17px;
  margin: 0 0 14px;
}
p,
small,
.hint {
  color: var(--muted);
}
small {
  font-size: 12px;
  display: block;
}
#search {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 11px 15px;
  width: min(650px, 75%);
  color: var(--muted);
  box-shadow: 0 3px 9px #18363106;
}
kbd {
  margin-left: auto;
  border: 1px solid var(--border);
  padding: 0 6px;
  border-radius: 5px;
}
#sub,
.filters {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  margin-bottom: 18px;
}
#sub:empty {
  display: none;
}
#sub button,
.link {
  background: none;
  border: none;
  color: var(--muted);
  font-size: 13px;
}
.link {
  color: var(--accent);
  padding: 4px;
}
.card,
dialog {
  border-radius: 16px;
  padding: 22px;
  margin-bottom: 18px;
  overflow: auto;
}
dialog {
  margin: auto;
  width: min(630px, 92vw);
  color: var(--fg);
  max-height: 80vh;
}
dialog::backdrop {
  background: #0f202660;
  backdrop-filter: blur(3px);
}
dialog input {
  width: 100%;
  margin: 16px 0;
}
.btn.primary {
  background: #126c58;
  color: white;
  border-color: #126c58;
}
.metrics,
.columns {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 16px;
}
.columns {
  grid-template-columns: minmax(0, 1.65fr) minmax(260px, 1fr);
  align-items: start;
}
.metrics button {
  text-align: left;
  padding: 19px;
  border-radius: 15px;
  margin-bottom: 20px;
}
.metrics strong {
  font: 600 30px system-ui;
  display: block;
  margin-top: 9px;
  letter-spacing: -1px;
}
.metrics svg {
  float: right;
  color: var(--accent);
}
.feed,
details {
  display: block;
  width: 100%;
  text-align: left;
  padding: 15px 0;
  border: 0;
  border-top: 1px solid var(--border);
  border-radius: 0;
}
.feed svg {
  float: left;
  width: 34px;
  height: 34px;
  padding: 8px;
  margin: 3px 13px 0 0;
  color: var(--accent);
  background: var(--soft);
  border-radius: 10px;
}
.feed strong,
.feed small {
  display: block;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
#tab-permissions {
  max-width: none;
}
#chart {
  display: grid;
  grid-template-columns: 1fr 1fr;
  column-gap: 22px;
}
#chart progress {
  align-self: center;
  margin: 0;
}
#chart small {
  grid-column: 1/-1;
  margin: 12px 0;
}
#tab-home .columns > div:last-child {
  display: flex;
  flex-direction: column;
}
#tab-home .feed strong {
  font-weight: 550;
}
#tab-home .feed small {
  margin-top: 3px;
}
#tab-home .metrics button:first-child {
  background: var(--soft);
  border-color: transparent;
  color: var(--accent);
}
#tab-home .metrics button:hover {
  border-color: var(--accent);
}
#tab-home .metrics button:first-child:hover {
  border-color: var(--accent);
}
#tab-home .card h2 {
  margin-bottom: 6px;
}
#tab-home .card > .row {
  padding-bottom: 8px;
}
#tab-home .card > .row button {
  font-weight: 500;
}
progress {
  display: block;
  width: 100%;
  height: 7px;
  accent-color: var(--accent);
  margin: 6px 0 15px;
}
pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  line-height: 1.8;
}
#inbox-list:empty,
#usage-detail:empty,
[hidden] {
  display: none !important;
}
#health-status {
  border: 0;
  color: var(--muted);
  padding: 0;
}
#health-status.ok:before {
  content: "● ";
  color: var(--ok);
}
#perm-extra {
  display: grid;
  gap: 12px;
  grid-template-columns: repeat(auto-fit, minmax(175px, 1fr));
  margin: 15px 0;
}
#perm-extra select {
  display: block;
  width: 100%;
}
#preview {
  padding: 14px;
  background: var(--soft);
  border-radius: 10px;
  margin: 14px 0;
}
@media (prefers-reduced-motion: no-preference) {
  button {
    transition: background 0.16s;
  }
}
@media (max-width: 980px) {
  .columns {
    display: block;
  }
  header,
  main {
    padding-inline: 22px;
  }
  .mem-grid {
    grid-template-columns: 1fr;
  }
}
@media (max-width: 760px) {
  .columns {
    display: flex;
    flex-direction: column;
    align-items: stretch;
  }
  .columns > div {
    width: 100%;
  }
  .columns > div:last-child {
    display: contents !important;
  }
  .columns > div:last-child > .card:first-child {
    order: -1;
  }
  .columns .card {
    margin: 0;
  }
  nav {
    inset: auto 0 0;
    width: 100%;
    flex-direction: row;
    justify-content: space-evenly;
    padding: 6px 2px calc(6px + env(safe-area-inset-bottom));
    border-top: 1px solid var(--border);
    gap: 0;
  }
  nav b,
  nav small,
  kbd {
    display: none;
  }
  nav button {
    flex-direction: column;
    gap: 3px;
    font-size: 11px;
    padding: 7px 8px;
  }
  header,
  main {
    margin: 0;
    padding-inline: 15px;
  }
  header {
    padding-top: 18px;
  }
  main {
    padding-bottom: 115px;
  }
  h1 {
    font-size: 24px;
    margin: 20px 0 14px;
  }
  .metrics {
    gap: 6px;
  }
  .metrics button {
    padding: 11px;
    font-size: 12px;
  }
  .metrics svg {
    display: none;
  }
  .metrics strong {
    font-size: 23px;
  }
  .card {
    padding: 16px;
  }
  #sub {
    flex-wrap: nowrap;
    overflow: auto;
  }
  #sub button {
    flex: none;
  }
  input[type="text"] {
    min-width: 0;
  }
  .mem-list {
    max-height: 235px;
  }
  #search {
    font-size: 12px;
    padding: 10px;
  }
  select {
    font-size: 13px;
  }
}
html:root {
  --bg: #f8f9fc;
  --fg: #1a2033;
  --muted: #656d82;
  --border: #e4e7f0;
  --accent: #5245c5;
  --soft: #eeebff;
  --second: #108b80;
  --third: #d88c3a;
}
html:root[data-theme="dark"] {
  --bg: #101116;
  --card: #191b23;
  --fg: #eff0f7;
  --muted: #a0a7bd;
  --accent: #b9adff;
  --soft: #302c4d;
  --border: #2a2d3a;
  --second: #4bd2b6;
  --third: #e5ad69;
}
nav {
  width: 206px;
  background: transparent;
}
nav button {
  background: transparent;
  border-radius: 11px;
}
nav b svg,
.btn.primary {
  background: #6254da;
  border-color: #6254da;
}
main,
header {
  margin-left: 206px;
  padding-inline: clamp(24px, 5vw, 92px);
}
body[data-page="0"] header {
  justify-content: flex-end;
  height: 0;
  padding-top: 36px;
  position: relative;
  z-index: 1;
}
body[data-page="0"] #heading {
  display: none;
}
.hero {
  position: relative;
  padding: 34px 0 38px;
  isolation: isolate;
}
.eyebrow {
  color: var(--accent);
  font-size: 11px;
  font-weight: 650;
  letter-spacing: 1.4px;
}
.hero h2 {
  font-size: clamp(29px, 2.65vw, 44px);
  margin: 5px 0 19px;
  letter-spacing: -1px;
}
.orb {
  position: absolute;
  right: 2%;
  top: -3%;
  width: 30%;
  pointer-events: none;
  z-index: -1;
  color: var(--accent);
}
.orb svg {
  width: 100%;
  height: auto;
  max-height: 254px;
}
#search-slot,
.hero > .row {
  width: 69%;
}
#search-slot #search {
  width: 100%;
  height: 68px;
  font-size: 16px;
  letter-spacing: 0.2px;
  padding-inline: 22px;
  border: 1px solid color-mix(in srgb, var(--accent) 32%, var(--border));
  border-radius: 19px;
  box-shadow:
    0 6px 25px #5844c511,
    0 2px 4px #4833bd0a;
}
#search-slot svg {
  width: 23px;
  height: 23px;
  color: var(--accent);
}
.hero > .row {
  margin-top: 10px;
  padding: 0 5px;
}
#tab-home .columns {
  gap: 22px;
  grid-template-columns: minmax(0, 1.5fr) minmax(310px, 1fr);
}
.card {
  padding: 24px;
  border-radius: 19px;
}
#tab-home .feed {
  padding-block: 17px;
}
#tab-home .feed svg {
  width: 37px;
  height: 37px;
  border-radius: 12px;
}
#attention .feed svg {
  background: color-mix(in srgb, var(--third) 11%, var(--card));
  color: var(--third);
}
#attention .feed:last-child {
  padding-bottom: 0;
}
#attention .feed + .feed svg {
  color: var(--err);
  background: color-mix(in srgb, var(--err) 9%, var(--card));
}
#tab-home .feed strong {
  font-size: 15px;
}
.totals {
  display: flex;
  gap: 16px;
  flex-wrap: wrap;
  padding-top: 4px;
}
.totals div {
  flex: 1;
  min-width: 68px;
}
.totals strong,
.token-note b {
  font: 600 24px system-ui;
  letter-spacing: -0.6px;
}
.distribution {
  display: flex;
  gap: 3px;
  margin: 16px 0 11px;
  overflow: hidden;
  border-radius: 8px;
  height: 10px;
}
.legend {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 18px;
  font-size: 12px;
}
.legend i {
  display: inline-block;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  margin-right: 6px;
}
.distribution i,
.legend i {
  background: var(--muted);
}
i.model {
  background: var(--accent);
}
i.memory {
  background: var(--second);
}
i.knowledge {
  background: var(--third);
}
.token-note {
  display: block;
  margin-top: 16px;
  padding-top: 13px;
  border-top: 1px solid var(--border);
}
#chart {
  display: block;
  margin-bottom: 20px;
}
#chart .token-note {
  display: flex;
  align-items: center;
  gap: 13px;
  flex-wrap: wrap;
}
#chart .token-note p {
  margin: 0;
  font-size: 13px;
}
#chart .token-note small:last-child {
  margin-left: auto;
}
#remote:not([hidden]) {
  margin-top: 16px;
  background: var(--bg);
  padding: 18px;
  border-radius: 13px;
}
.mem-grid.reading {
  display: block;
}
.prose {
  max-width: 760px;
  line-height: 1.9;
  font-size: 15px;
}
.prose p {
  color: var(--fg);
  margin: 8px 0;
}
.prose h3,
#remote h3 {
  font-size: 16px;
  margin: 23px 0 8px;
  color: var(--accent);
  font-weight: 600;
}
.prose h3:first-child {
  margin-top: 0;
}
.bullet {
  padding-left: 20px;
  position: relative;
}
.bullet:before {
  content: "";
  width: 6px;
  height: 6px;
  background: var(--accent);
  position: absolute;
  left: 2px;
  top: 11px;
  border-radius: 50%;
}
.field {
  display: grid;
  grid-template-columns: minmax(90px, 22%) 1fr;
  padding: 9px 0;
  gap: 10px;
}
.field span {
  color: var(--muted);
}
.field b {
  font-weight: 500;
}
.scope {
  color: var(--muted);
  font-size: 12px;
  padding: 12px 0;
}
.scope summary {
  cursor: pointer;
}
#mem-detail details {
  margin-top: 24px;
}
#events details {
  padding: 0;
}
#events summary {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 14px 5px;
  cursor: pointer;
}
#events summary::-webkit-details-marker {
  display: none;
}
.event-main {
  flex: 1;
  min-width: 0;
}
.event-main b {
  font-weight: 550;
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.event-icon {
  padding: 7px 10px;
  color: var(--accent);
  background: var(--soft);
  border-radius: 10px;
}
.event-detail {
  padding: 14px 20px;
  background: var(--bg);
  border-radius: 10px;
  margin-bottom: 12px;
}
.pill {
  display: inline-block;
  background: var(--soft);
  color: var(--accent);
  border-radius: 20px;
  padding: 3px 10px;
  margin: 3px;
  font-size: 12px;
}
.trouble {
  color: var(--err);
  background: color-mix(in srgb, var(--err) 8%, var(--card));
}
time {
  font-size: 12px;
  color: var(--muted);
  min-width: 95px;
  text-align: right;
}
.filters > * {
  background: var(--bg);
  border-color: transparent;
  padding: 9px;
  font-size: 13px;
  min-width: 0;
}
.filters #keyword {
  flex: 1;
  min-width: 150px;
}
.control {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 0;
}
.control > span {
  font-weight: 500;
}
.choices {
  display: inline-flex;
  border-radius: 10px;
  padding: 3px;
  background: var(--bg);
  gap: 2px;
}
.choices label {
  padding: 4px 9px;
  border-radius: 7px;
  color: var(--muted);
  cursor: pointer;
  font-size: 13px;
  position: relative;
}
.choices label:has(:checked) {
  background: var(--card);
  color: var(--accent);
  box-shadow: 0 2px 5px #16143114;
}
.choices input {
  position: absolute;
  opacity: 0;
  inset: 0;
  cursor: pointer;
  margin: 0;
  width: 100%;
}
.choices label:focus-within {
  outline: 2px solid var(--accent);
}
#perm-extra {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 0 40px;
}
#perm-extra h3 {
  grid-column: 1/-1;
  border-top: 1px solid var(--border);
  margin: 16px 0 0;
  padding-top: 14px;
  font-size: 15px;
}
#perm-options {
  grid-template-columns: repeat(4, minmax(0, 1fr));
}
#perm-options label {
  border-radius: 12px;
}
#perm-options small {
  margin-left: 0;
}
#perm-options input {
  accent-color: var(--accent);
}
#perm-feedback:not(:empty) {
  padding: 14px;
  border-radius: 10px;
  background: var(--soft);
  margin-bottom: 12px;
}
#preview {
  line-height: 1.8;
}
#impact {
  font-family: inherit;
  font-size: 14px;
  line-height: 2;
}
#settings-head {
  display: flex;
  align-items: center;
  gap: 16px;
  margin-bottom: 15px;
  flex-wrap: wrap;
}
#settings-head h2 {
  margin: 0;
}
#settings-head small {
  margin-left: auto;
}
#prefs-actions {
  position: sticky;
  bottom: 12px;
  z-index: 2;
  padding: 12px 15px;
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: 13px;
  box-shadow: 0 5px 18px #2327460a;
}
#perm-form {
  overflow: visible;
}
#perm-form:has(#perm-save:disabled) #prefs-actions {
  position: static;
  box-shadow: none;
}
#prefs-actions strong {
  font-size: 13px;
  flex: 1;
}
#tab-usage td,
#tab-usage th {
  padding: 13px 8px;
}
#tab-usage tr:hover {
  background: var(--bg);
}
#tab-usage td:last-child button {
  border: none;
  color: var(--accent);
  background: var(--soft);
  padding: 4px 9px;
}
@media (max-width: 1080px) {
  #perm-options {
    grid-template-columns: 1fr 1fr;
  }
  #perm-extra {
    grid-template-columns: 1fr;
  }
  .orb {
    top: 12%;
  }
}
@media (max-width: 760px) {
  nav {
    width: 100%;
    background: var(--card);
  }
  main,
  header {
    margin-left: 0;
    padding-inline: 16px;
  }
  .hero {
    padding: 3px 0 21px;
  }
  .hero h2 {
    font-size: 25px;
    margin: 9px 0 17px;
  }
  .orb {
    width: 23%;
    top: 7%;
  }
  body[data-page="0"] header {
    padding-top: 22px;
  }
  #search-slot,
  .hero > .row {
    width: 100%;
  }
  #search-slot #search {
    height: 55px;
    font-size: 14px;
    padding-inline: 15px;
  }
  #tab-home .columns {
    gap: 14px;
  }
  #tab-home .feed {
    padding-block: 13px;
  }
  .card {
    padding: 17px;
  }
  #events summary {
    gap: 6px;
    display: grid;
    grid-template-columns: 1fr auto;
  }
  .event-icon {
    display: none;
  }
  .event-main {
    grid-row: 1/3;
  }
  time {
    text-align: right;
    font-size: 11px;
  }
  .pill {
    justify-self: end;
  }
  #prefs-actions {
    bottom: 72px;
    padding: 10px;
    gap: 6px;
  }
  .control {
    flex-wrap: wrap;
  }
  .filters input {
    max-width: 48%;
  }
  #tab-usage td,
  #tab-usage th {
    padding: 11px 5px;
  }
  #perm-options label {
    font-size: 13px;
  }
  #perm-options small {
    font-size: 12px;
  }
  .totals {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
  }
  #today .totals {
    grid-template-columns: 1fr 1fr;
  }
}
`;
export const workspace = String.raw`
const byId = (id) => document.getElementById(id);
const pages = ["概览", "我的上下文", "处理记录", "用量", "设置"];
const sections = [
  [],
  ["画像", "关注事项", "兴趣偏好", "记忆", "知识", "技能", "每日日记"],
  ["全部", "Dream", "归档处理", "同步", "审批", "异常", "调用", "检索痕迹", "运行日志"],
  ["总览", "模型", "记忆", "知识库", "逐次明细"],
  [
    "初始化与连接",
    "归档策略",
    "来源与插件",
    "Dream",
    "记忆与技能",
    "隐私与授权",
    "模型与检索",
    "服务与诊断",
  ],
];
const paths = [
  "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
  "M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14",
  "M3 12a9 9 0 1 0 2-5L3 9m0-5v5h5m4-2v5l3 2",
  "M4 20V10m5 10V4m5 16v-7m5 7V7",
  "M4 6h5m4 0h7M4 12h10m4 0h2M4 18h2m4 0h10M13 6a2 2 0 1 1-4 0 2 2 0 0 1 4 0M18 12a2 2 0 1 1-4 0 2 2 0 0 1 4 0M10 18a2 2 0 1 1-4 0 2 2 0 0 1 4 0",
  "M17 10A7 7 0 1 1 3 10a7 7 0 0 1 14 0m-2 5 6 6",
  "M3 12l9-6 9 6-9 6zM3 16l9 6 9-6M3 8l9-6 9 6",
];
const icon = (index) =>
  '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="' +
  paths[index] +
  '"/></svg>';
const media = matchMedia("(prefers-color-scheme:dark)");
function theme() {
  document.documentElement.dataset.theme =
    byId("theme").value || (media.matches ? "dark" : "light");
}
byId("theme").onchange = media.onchange = theme;
theme();
byId("brand").innerHTML = icon(6) + "pctx";
byId("search").insertAdjacentHTML("afterbegin", icon(5));
const nav = document.querySelector("nav");
pages.forEach((name, index) => {
  const button = document.createElement("button");
  button.innerHTML = icon(index) + name;
  button.onclick = () => go(index, index === 4 ? 1 : 0);
  nav.insertBefore(button, nav.lastElementChild);
});
let page = 0,
  part = 0,
  records = [],
  documents = [],
  offset = 0,
  revision = 0;
const show = (name) => byId("tab-" + name).classList.add("active");
const jump = (label, target, section = 0) =>
  '<button class="link" data-go="' + target + "," + section + '">' + label + " ↗</button>";
document.addEventListener("click", (event) => {
  const button = event.target.closest("[data-go],[data-decision],[data-plugin],[data-memory]");
  if (!button) return;
  const data = button.dataset;
  if (data.go) {
    if(data.finding)selectedFinding=data.finding;
    if (data.doc) {
      selectedMemKey = data.doc;
      byId("mem-scope").value = "";
    }
    byId("dialog").close();
    go(...data.go.split(",").map(Number), false, data);
  }
  if (data.decision && confirm("确认处理这条提案？批准后将应用变更。"))
    decideInbox(data.id, data.decision);
  if (data.plugin && !byId("discard").disabled) return alert("请先处理设置草稿");
  if (data.plugin && confirm("更改插件状态可能启动来源采集，继续？"))
    togglePlugin(data.plugin, data.enable === "true");
  if (data.memory) selectMemoryCard(data.memory);
});
const read = async (path) => {
  const response = await apiFetch("/v1/" + path);
  if (!response.ok) throw Error();
  return response.json();
};
const humanStatus = (value) =>
  ({
    success: "成功",
    failed: "失败",
    pending: "待审批",
    rejected: "已拒绝",
    approved: "已批准",
    interrupted: "已中断",
    denied: "拒绝",
    info: "信息",
    trace: "检索",
    error: "错误",
    warn: "警告",
    done: "完成", partial: "部分完成", polling: "等待回执",
    unknown: "待核验",
    ready: "等待处理",
    review: "待审核",
  })[value] || value;
const operationName = (value) =>
  ({
    startup_profile:"启动画像",
    automatic_local:"自动召回",
    "doc.list": "读取知识库目录",
    "profile.get": "读取云画像",
    "node.show": "核验记忆节点",
    list: "读取记忆目录",
    search: "检索",
    split: "拆分",
    synthesis: "归纳",
    privacy:"隐私判断",
    route: "分流",
    "job.status": "任务状态",
    syncFile: "同步文件",
    curate: "记录内容",
    "server.started": "后台启动",
    "run.failed": "归纳未完成",
    "run.completed": "归纳完成",
    "run.preview": "预览归纳",
    query: "检索上下文",
    profile: "查看画像",
    expand: "展开正文",
    messages: "记忆提取",
    knowledge: "知识归档",
    custom: "自定义记忆",
    segment: "日记分段",
  })[value] || value;
function usageDetail(payload) {
  const item = payload.items[0];
  const attempts = item.attempts.map((attempt) =>
    [
      stamp(attempt.sentAt),
      attempt.retryOf ? "重试" : attempt.pollFor ? "轮询" : "请求",
      humanStatus(attempt.status),
      attempt.ms == null ? "" : attempt.ms + " ms",
      item.kind === "model" ? "Token " + (attempt.tokens?.total ?? "未知") +" · 输入 "+(attempt.tokens?.input??"未知")+" · 输出 "+(attempt.tokens?.output??"未知")+" · 结束 "+(attempt.finish??"未知") : "",
    ]
      .filter(Boolean)
      .join(" · "),
  );
  return [
    operationName(item.operation) + " · " + humanStatus(item.status),
    "追踪编号  " + item.traceId,
    "来源  " + sourceName(item.source) + (item.cache ? " · 命中缓存" : ""),
    ...(item.reasons?.length?["处理原因  "+item.reasons.join(" · ")]:[]),
    ...attempts,
    "",
    "关联操作",
    ...(payload.trace || []).map(
      (row) =>
        operationName(row.operation) +
        " · " +
        humanStatus(row.status) +
        " · " +
        row.attempts +
        " 次发送"+(row.reasons?.length?" · "+row.reasons.join(" · "):""),
    ),
  ].join("\n");
}
function recordLink(item) {
  if (item.docId)
    return (
      '<button class="link" data-go="1,3" data-doc="' +
      esc(item.docId) +
      '">查看本机正文 ↗</button>'
    );
  if (item.trace)
    return (
      '<button class="link" data-go="3,0" data-trace="' +
      esc(item.trace) +
      '" data-day="' +
      esc(new Date(item.time).toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" })) +
      '">追踪关联调用 ↗</button>'
    );
  if (item.type === 4) return jump("查看审批", 2, 4);
  if (item.type === 7) return jump("检索调试", 2, 7);
  return jump("服务与诊断", 4, 7);
}
const stamp = (value) => new Date(value).toLocaleString("zh-CN", { hour12: false });
const feed = (title, subtitle, target, section, index = 2, docId) =>
  '<button class="feed" data-doc="' +
  esc(docId) +
  '" data-go="' +
  target +
  "," +
  section +
  '">' +
  icon(index) +
  "<strong>" +
  esc(title) +
  "</strong><small>" +
  esc(subtitle) +
  "</small></button>";
const kindName = (kind) =>
  ({
    wiki: "知识",
    personal: "个人记忆",
    procedure: "工作流程",
    daily: "每日日记",
    skill: "技能",
    profile: "画像",
    active: "关注事项",
  })[kind] || kind;
function prose(raw, title) {
  const body = String(raw || "")
    .replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .trim();
  const rendered = [];
  for (const rawLine of body.split(/\r?\n/)) {
    let line = rawLine
      .trim()
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, "[图片 $1]")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/\[\[([^\]]+)\]\]/g, "$1");
    if (
      !line ||
      /^# (Profile|Active Context \(L1\))$/i.test(line) ||
      line === "# " + title ||
      line.includes("(No active items yet)")
    )
      continue;
    const heading = /^#{1,6}\s+/.test(line),
      list = /^[-*+]\s/.test(line);
    line = line.replace(/^(#{1,6}|[-*+])\s+/, "");
    const field = /^([^：:]{1,18})[：:]\s*(.*)$/.exec(line);
    const rich = (text) => esc(text).replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    if (heading) rendered.push("<h3>" + rich(line) + "</h3>");
    else if (field && !/^\d+$/.test(field[1]))
      rendered.push(
        '<div class="field"><span>' +
          esc({ Role: "职业角色", Preferences: "表达偏好" }[field[1]] || field[1]) +
          "</span><b>" +
          rich(field[2]) +
          "</b></div>",
      );
    else rendered.push('<p class="' + (list ? "bullet" : "") + '">' + rich(line) + "</p>");
  }
  return (
    '<article class="prose">' +
    (rendered.join("") || "<p>还没有内容。可以从本机记录中补充。</p>") +
    "</article>"
  );
}
function original(raw, meta = "") {
  return (
    '<details class="scope"><summary>原始内容与元数据</summary>' +
    meta +
    "<pre>" +
    esc(raw) +
    "</pre></details>"
  );
}
function profileFields(fields) {
  const groups = new Map();
  for (const field of fields) {
    const group = field.group || "其他";
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(field);
  }
  return (
    [...groups]
      .map(
        ([name, items]) =>
          "<h3>" +
          esc(name) +
          "</h3>" +
          items
            .map(
              (field) =>
                '<div class="field"><span>' +
                esc(field.name) +
                "</span><b>" +
                esc(field.value) +
                "</b></div>",
            )
            .join(""),
      )
      .join("") || "<p>暂无可见云画像。</p>"
  );
}
function drawOrbit() {
  const waves = Array.from(
    { length: 23 },
    (_, index) =>
      '<ellipse cx="120" cy="98" rx="' +
      (86 - index * 1.2) +
      '" ry="' +
      (29 + index * 0.55) +
      '" transform="rotate(' +
      (-32 + index * 4) +
      ' 120 98)" stroke-opacity="' +
      (0.32 + index * 0.022) +
      '"/>',
  );
  byId("orb").innerHTML =
    '<svg viewBox="0 0 240 196" fill="none" stroke="currentColor" stroke-width="0.95">' +
    waves.join("") +
    '<circle cx="120" cy="98" r="4" fill="currentColor"/><circle cx="120" cy="98" r="12" opacity=".35"/></svg>';
}
drawOrbit();
const sourceName = (value) =>
  ({
    "agent:cli": "命令行",
    cli: "命令行",
    web: "本机 Web",
    mcp: "MCP 工具",
    agent: "智能体",
    "agent.assistant":"宿主助手",
    "agent.user":"宿主输入（未证实本人）",
    hook:"宿主 Hook",
    daemon: "后台服务",
    engine: "本地引擎",
    dws: "钉钉",
    dream: "Dream 归纳",
    manual: "手动导入",
    daily: "日记",
    plugin: "来源插件",
    user: "本人",
    governance: "审批",
    bailian: "百炼",
    wiki: "知识",
    personal: "个人记忆",
    external_untrusted: "外部来源",
  })[value] || String(value || "本机").replace(/^agent:/, "智能体 · ");
const types = ["文档", "Dream", "归档处理", "同步", "审批", "异常", "调用", "检索", "日志"];
function activity(overview, compact = false) {
  if (!overview) return "<p>暂无读取权限，请核对本机身份。</p>";
  const stats = overview.summary;
  if (!stats.calls) return "<p>还没有调用。实际请求会按服务显示在这里。</p>";
  const service = {
    model: "模型",
    memory: "记忆",
    knowledge: "知识库",
    source: "来源",
    decision: "规则",
  };
  const counts = {};
  for (const [key, bucket] of Object.entries(overview.groups)) {
    const name = key.split("|")[0];
    counts[name] = (counts[name] || 0) + bucket.attempts;
  }
  const entries = Object.entries(service).filter(([key]) => counts[key]);
  let html =
    '<div class="totals">' +
    [
      ["逻辑操作", stats.calls],
      ["实际请求", stats.attempts],
      ...(compact
        ? []
        : [
            ["重试", stats.retries],
            ["轮询", stats.polls],
            ["缓存命中", stats.cache],
            ["失败请求", stats.sendFailed],
          ]),
    ]
      .map(
        ([label, value]) => "<div><small>" + label + "</small><strong>" + value + "</strong></div>",
      )
      .join("") +
    "</div>";
  if (entries.length)
    html +=
      '<div class="distribution">' +
      entries
        .map(([key]) => '<i class="' + key + '" style="flex:' + counts[key] + '"></i>')
        .join("") +
      '</div><div class="legend">' +
      entries
        .map(
          ([key, label]) =>
            '<span><i class="' + key + '"></i>' + label + " " + counts[key] + "</span>",
        )
        .join("") +
      "</div>";
  const models = stats.full + stats.partial + stats.unknown;
  const known = stats.known;
  if (!models) return html + '<small class="token-note">暂无模型调用</small>';
  html +=
    '<div class="token-note"><small>模型 Token · 已上报</small><b>' +
    (known.total.sum == null ? "总量未上报" : known.total.sum.toLocaleString()) +
    "</b>";
  if (!compact)
    html +=
      "<p>输入 " +
      (known.input.sum ?? "未上报") +
      "　输出 " +
      (known.output.sum ?? "未上报") +
      "　缺少总量的请求 " +
      known.total.missing +
      "</p><small>完整 " +
      stats.full +
      "　部分上报 " +
      stats.partial +
      "　完全未知 " +
      stats.unknown +
      "</small>";
  return html + "</div>";
}
function localStamp(value) {
  const date = new Date(value);
  const now = new Date();
  return (
    (date.toDateString() === now.toDateString()
      ? "今天"
      : date.toLocaleDateString("zh-CN", { month: "short", day: "numeric" })) +
    " " +
    date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false })
  );
}
let historyCursor = "",
  historyTimer;
function recordTitle(item) {
  // Only normalize machine event identifiers. Keep document titles and raw messages intact.
  if ([2, 3].includes(item.type) && !item.docId && /^v3(?:[._:-]|$)/iu.test(item.title))
    return types[item.type];
  return operationName(item.title);
}
function archiveModeLabel(policy) {
  if (policy?.v3) {
    switch (policy.mode) {
      case "local": return "仅本地";
      case "search": return "云端检索";
      case "manual": return "手动批准";
      case "auto": return "自动归档";
    }
  }
  return "请选择归档方式";
}
async function timeline(token) {
  if (page === 0) {
    const [memory, inbox, usage, history, policy] = await Promise.all([
      read("memories"),
      read("inbox"),
      read("usage/summary?tz=Asia%2FShanghai").catch(() => null),
      read("history?home=1"),
      read("permissions").catch(() => null),
    ]);
    if (token !== revision) return;
    documents = memory.documents;
    records = history.recent.concat(history.errors);
    byId("policy").textContent = policy ? archiveModeLabel(policy) : "查看策略";
    const pending = inbox.items.filter((item) => item.status === "pending");
    byId("index-size").textContent = "已索引 " + documents.length + " 份本机文档";
    byId("recent").innerHTML =
      history.recent
        .map((item) =>
          feed(
            recordTitle(item),
            localStamp(item.time) +
              "　" +
              sourceName(item.source) +
              " → " +
              (item.docId ? kindName(item.info.split(" ")[0]) : humanStatus(item.status)),
            item.docId ? 1 : 2,
            item.docId ? 3 : item.type,
            item.docId ? 1 : 2,
            item.docId,
          ),
        )
        .join("") || feed("从一条日记开始", "在终端运行 pctx curate --help 查看记录方式", 1, 6, 1);
    byId("attention").innerHTML =
      '<div class="row"><h2>待处理</h2><span class="badge">' +
      (pending.length + history.count) +
      "</span></div>" +
      ((pending.length
        ? feed(
            pending[0].title,
            sourceName(pending[0].trust) + " · " + pending.length + " 项待审批",
            2,
            4,
            1,
          )
        : "") +
        (history.count
          ? feed(
              recordTitle(history.errors[0]),
              sourceName(history.errors[0].source) + " · " + history.count + " 条异常",
              2,
              5,
              2,
            )
          : "") || "<p>没有待审批或异常记录。</p>");
    byId("today").innerHTML = activity(usage, true);
    return;
  }
  await historyPage(0);
}
async function historyPage(start) {
  const token = ++revision;
  const params = new URLSearchParams({ type: String(part), offset: String(start) });
  if (start || historyCursor) params.set("cursor", historyCursor);
  for (const key of ["from", "to", "keyword", "source", "state"])
    if (byId(key).value) params.set(key, byId(key).value);
  try {
    const result = await read("history?" + params);
    if (token !== revision) return;
    records = result.items;
    offset = start;
    historyCursor = result.cursor;
    byId("count").textContent = result.count + " 条 · 第 " + (start / 12 + 1) + " 页";
    byId("prev").disabled = !start;
    byId("next").disabled = !result.more;
    byId("events").innerHTML =
      records
        .map(
          (item) =>
            '<details><summary><span class="event-icon">' +
            icon(item.type === 4 ? 1 : item.type === 6 ? 3 : 2) +
            '</span><span class="event-main"><b>' +
            esc(recordTitle(item)) +
            "</b><small>" +
            esc(types[item.type] + " · " + sourceName(item.source)) +
            '</small></span><span class="pill ' +
            (["error", "failed", "warn", "denied", "interrupted"].includes(item.status)
              ? "trouble"
              : "") +
            '">' +
            esc(humanStatus(item.status)) +
            "</span><time>" +
            esc(localStamp(item.time)) +
            '</time></summary><div class="event-detail"><small>' +
            esc(stamp(item.time)) +
            "</small><p>" +
            esc(item.privacyId?policyName(item.info)+" · "+item.privacyId.slice(0,10):item.info) +
            "</p>" +
            (item.trace ? "<small>追踪编号 " + esc(item.trace) + "</small>" : "") +
            (item.privacyId?'<button class="link" data-go="4,5" data-finding="'+esc(item.privacyId)+'">标记范围或纠正 ↗</button>':recordLink(item)) +
            "</div></details>",
        )
        .join("") || "<p>没有可见记录。请调整条件或刷新快照。</p>";
  } catch {
    if (token === revision) {
      byId("events").textContent = "当前快照不可用，请刷新。";
      byId("prev").disabled = byId("next").disabled = true;
    }
  }
}
byId("prev").onclick = () => historyPage(offset - 12);
byId("next").onclick = () => historyPage(offset + 12);
function refreshHistory() {
  historyCursor = "";
  historyPage(0);
}
byId("refreshHistory").onclick = refreshHistory;
for (const key of ["from", "to", "keyword", "source", "state"])
  byId(key).oninput = () => {
    clearTimeout(historyTimer);
    historyTimer = setTimeout(refreshHistory, 180);
  };
const dialog = byId("dialog");
let searchVersion = 0,
  searchPending;
async function search() {
  const version = ++searchVersion;
  const phrase = byId("term").value.toLowerCase().trim();
  const result = await postLocal("local-search", { query: phrase });
  if (!dialog.open || version !== searchVersion) return;
  const matches = result.documents;
  byId("matches").innerHTML =
    (result.profile ? feed("个人画像", "本机", 1, 0, 1) : "") +
      (result.active ? feed("关注事项", "本机", 1, 1, 1) : "") +
      matches
        .slice(0, 50)
        .map(
          (doc, index) =>
            '<button class="feed" data-result="' +
            index +
            '">' +
            icon(1) +
            "<strong>" +
            esc(doc.title || doc.relPath) +
            "</strong><small>" +
            esc(kindName(doc.kind) + " · " + (doc.scope === "private" ? "私密" : "本机")) +
            "</small></button>",
        )
        .join("") +
      records
        .filter((item) => !item.docId && String(item.title).toLowerCase().includes(phrase))
        .slice(0, 6)
        .map((item) => feed(recordTitle(item), sourceName(item.source), 2, item.type))
        .join("") || "<p>未找到本机内容，尝试标题、标签或记录名称。</p>";
  byId("matches")
    .querySelectorAll("[data-result]")
    .forEach(
      (button) =>
        (button.onclick = () => {
          dialog.close();
          selectedMemKey = matches[button.dataset.result].id;
          byId("mem-scope").value = "";
          go(1, 3);
        }),
    );
}
byId("search").onclick = async () => {
  dialog.showModal();
  byId("term").focus();
  byId("term").select();
  searchPending = search().catch(() => (byId("matches").textContent = "本机索引不可用"));
};
dialog.onclose = () => {
  byId("matches").replaceChildren();
  byId("term").value = "";
};
byId("term").oninput = () => {
  byId("matches").replaceChildren();
  searchPending = search().catch(() => (byId("matches").textContent = "本机索引不可用"));
};
byId("term").onkeydown = (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    searchPending?.then(() => byId("matches").querySelector("button")?.click());
  }
};
document.addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    byId("search").click();
  }
});
function directory(kind) {
  const box = byId("remote");
  const start = document.createElement("button");
  start.textContent = "浏览云端目录 ↗";
  box.before(start);
  async function load(number) {
    const generation = revision;
    start.disabled = true;
    box.hidden = false;
    box.textContent = "正在核验访问权限…";
    try {
      const result = await apiFetch("/v1/cloud/directory", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind, page: number }),
      });
      if (!result.ok) throw Error();
      const data = await result.json();
      if (generation !== revision) return;
      box.innerHTML =
        "<small>云端 · 第 " +
        number +
        " 页 · 翻页会向百炼请求下一批数据</small>" +
        data.rows
          .map(
            (item) =>
              "<details><summary>" +
              esc(item.title) +
              "</summary>" +
              esc(item.detail) +
              "</details>",
          )
          .join("");
      if (!data.rows.length)
        box.append("本页没有可见条目。若预期有内容，请核对项目绑定和读取权限。");
      for (const direction of [-1, 1]) {
        const button = document.createElement("button");
        button.textContent = direction === 1 ? "联网读取下一页" : "联网读取上一页";
        button.disabled = direction === 1 ? !data.more : number === 1;
        button.onclick = () => load(number + direction);
        box.append(button);
      }
      const content = box.firstChild;
      setTimeout(() => {
        if (box.firstChild === content) box.textContent = "已清除云端结果，请重新读取。";
      }, 30000);
    } catch {
      box.textContent =
        "无法读取云端目录。请核对管理权限、当前身份和资源绑定，检索模式不开放管理目录。";
    } finally {
      start.disabled = false;
    }
  }
  start.onclick = () => load(1);
}
const fields = [
  ["agent", "Agent 文档"],
  ["attachments", "会话附件"],
  ["channels.groups", "群聊"],
  ["channels.direct", "私聊"],
  ["channels.documents", "关联文档"],
  ["channels.minutes", "纪要"],
  ["controls.wiki", "Wiki"],
  ["controls.daily", "日记即时分流"],
  ["controls.facts", "事实抽取", "manual auto"],
  ["controls.skillReview", "轨迹送审", "manual auto"],
  ["controls.backfill", "历史补归档", "off manual"],
];
function saved(name) {
  const [group, key] = name.split(".");
  if (key) return (group === "channels" ? permState.dingtalkChannels : permState.controls)[key];
  return (
    {
      agent: permState.agentPreference,
      attachments: permState.attachmentPreference,
      dingtalk: permState.dingtalkPreference,
    }[name] ?? permState[name]
  );
}
const names = {
  smart:"智能（先本机后云端）",parallel:"本机云端并行",
  manual: "手动批准",
  auto: "自动",
  local: "仅本机",
  off: "关闭",
  on: "开启",
  default: "普通",
  private: "私密",
  search: "云端检索",
  legacy: "沿用旧策略",
  true: "开启",
  false: "关闭",
};
const extraFields = {
  time: "归纳时间",
  enabled: "定时归纳",
  cloud: "归纳写入知识库",
  defaultTopK: "返回条数",

};
function choose(name, label, choices) {
  return (
    '<div class="control"><span>' +
    label +
    '</span><div class="choices">' +
    choices
      .map(
        (value) =>
          '<label><input type="radio" name="' +
          name +
          '" value="' +
          value +
          '" ' +
          (String(saved(name)) === value ? "checked" : "") +
          ">" +
          names[value] +
          "</label>",
      )
      .join("") +
    "</div></div>"
  );
}
function fillSettings() {
  const labels = { 0: "知识与日记", 4: "钉钉来源与材料", 10: "记忆与技能" };
  const list = [
    fields[6],
    fields[7],
    fields[0],
    fields[10],
    ["dingtalk", "钉钉归档"],
    fields[2],
    fields[3],
    fields[1],
    fields[4],
    fields[5],
    fields[8],
    fields[9],
  ];
  byId("perm-extra").innerHTML = list
    .map(
      ([name, label, choices = "local auto"], index) =>
        (labels[index] ? "<h3>" + labels[index] + "</h3>" : "") +
        choose(name, label, [
          ...(saved(name) === "legacy" ? ["legacy"] : []),
          ...choices.split(" "),
        ]),
    )
    .join("");
  byId("scope-option").innerHTML = choose("defaultScope", "默认记录范围", ["default", "private"]);
  byId("schedule").innerHTML =
    choose("enabled", "定时归纳", ["false", "true"]) +
    '<label class="control">每天运行时间<input type="time" name="time" value="' +
    esc(permState.time) +
    '"></label>' +
    (!permState.time
      ? "<small>自定义计划 " + esc(permState.cron) + "，选择时间将替换为每日运行。</small>"
      : "") +
    choose("cloud", "允许归纳写入知识库", ["false", "true"]) +
    "<p>云归纳独立于日记即时分流。关闭后不再自动写入，重新开启从新授权时间起生效。</p>";
  byId("retrieval").innerHTML =
    '<label class="control">返回条数<input name="defaultTopK" required type="number" min="1" max="50" value="' +
    esc(permState.defaultTopK) +
    '"></label><p>主动查询默认向获准的云库发送检索词。本机相关度只影响排序，不控制云检索。</p>' +
    jump("打开检索调试", 2, 7);
  perm("form").elements.mode.value = permState.mode;
  preview();
  if (page === 4) settings();
}
function skillPanel() {
  const box = byId("skills");
  box.innerHTML =
    '<h3>原生技能审核</h3><p>仅列出当前身份有权审核的候选。查看内容和批准时都会联网核验版本。</p><button id="candidates">查看本机候选</button><div id="review"></div>';
  byId("candidates").onclick = async () => {
    const panel = byId("review");
    try {
      const { choices } = await postLocal("skill-review", { action: "list" });
      panel.textContent = choices.length ? "" : "没有可审核的候选。";
      choices.forEach((choice, index) => {
        const button = document.createElement("button");
        button.textContent = "联网审核候选 " + (index + 1);
        button.onclick = async () => {
          if (!confirm("向百炼请求该技能的当前版本？")) return;
          panel.textContent = "正在核验…";
          try {
            const item = await postLocal("skill-review", { action: "review", ...choice });
            panel.innerHTML =
              "<h3>" + esc(item.name || "技能内容") + "</h3><pre>" + esc(item.content) + "</pre>";
            const approve = document.createElement("button");
            approve.textContent = "批准当前版本";
            approve.onclick = async () => {
              if (!confirm("确认已审阅完整技能并允许使用？将联网复核，版本变化会拒绝。")) return;
              approve.disabled = true;
              try {
                await postLocal("skill-review", {
                  action: "approve",
                  ...choice,
                  version: item.version,
                });
                panel.textContent = "当前版本已批准。";
              } catch {
                panel.textContent = "版本或授权已变化，请重新审核。";
              }
            };
            panel.append(approve);
          } catch {
            panel.textContent = "无法核验技能版本或读取权限。";
          }
        };
        panel.append(button);
      });
    } catch {
      panel.textContent = "没有可用的审核权限或记忆项目。";
    }
  };
}
async function recallDetails() {
  const target = byId("recall-details"), select = byId("recall-host");
  const host = select.value, token = revision;
  target.textContent = "读取中…";
  select.onchange = byId("recall-refresh").onclick = recallDetails;
  try {
    const data = await postLocal("hosts", {history:host});
    if (select.value !== host || token !== revision) return;
    const rows = data.recent;
    if (!rows) throw Error();
    target.textContent = rows.length ? "" : "暂无记录";
    const number = value => Number.isSafeInteger(value) ? value : "未知";
    const labels = {agent:"宿主",dingtalk:"在线钉钉文档",dws:"钉钉",wiki:"知识",daily:"日记",skill:"技能",profile:"画像",interest:"兴趣",focus:"关注",dream:"归纳",local:"本机",memory:"记忆库",knowledge:"知识库",other:"其他"};
    const sources = counts => counts ? Object.entries(counts).map(([key,value]) => (labels[key] || "其他")+" "+number(value)).join("、") || "0" : "未知";
    const state = key => ({success:"成功",local:"仅本地",denied:"受限",unavailable:"未就绪",error:"异常",timeout:"超时",privacy:"隐私或无安全主题",cache:"复用",requested:"查询",partial:"部分成功",none:"未查"})[key] || "未知";
    for (const row of rows) {
      const details = document.createElement("details"), title = document.createElement("summary");
      const info = row.diagnostics;
      const reason = ({denied:"无权",privacy:"隐私",no_match:"无匹配",no_candidates:"无候选",no_authorized_candidates:"无授权候选",timeout:"超时",error:"异常",reuse:"已返回过",limit:"预算上限",inapplicable:"不适用",no_question:"无问题"})[row.reason];
      title.textContent = new Date(row.at).toLocaleString()+" · "+(row.channel==="automatic"?"自动":"主动")+" · "+(reason || (row.searched?"检索":"跳过"))+" · 云端 "+state(row.cloud)+(row.cached?" · 含缓存":"")+" · 返回 "+number(row.returned);
      details.append(title);
      const line = text => { const entry = document.createElement("p"); entry.textContent = text; details.append(entry); };
      if(row.channel==="automatic")line((row.sessionTag?"会话 "+row.sessionTag+" · ":"")+"检索尝试 "+(row.searched?"是":"否")+" · Hook 已输出 "+number(row.hookOutput)+" 条（宿主接收与采纳需另核验）");
      if (!info) line("未记录分阶段数据 · 命中、过滤、重复、截断及注入未知");
      else {
        if(info.dingtalk)line("钉钉文档 "+(info.dingtalk.round==="ai"?"AI 补查":"关键词 · AI 未请求")+" "+JSON.stringify(info.dingtalk));
        line(info.includePrivate===undefined?"知识范围未知":info.includePrivate?"包含私人知识 · 仅本地":"仅公开知识");
        line("项目历史未通过权限或有效性核验 "+number(info.unverifiedHistory)+" · 本地原始命中 "+sources(info.localRaw)+" · 关键词过滤 "+number(info.localFiltered)+" · 本地入围 "+sources(info.local));
        for (const key of ["memory","knowledge"]) {
          if (!info.status?.[key]) continue;
          const counts = info[key];
          if(key==="knowledge" && (counts.rows || counts.fragments)){
            const stages=(values,names)=>Object.entries(names).filter(([name])=>values?.[name]!==undefined).map(([name,label])=>label+" "+number(values[name])).join(" · ");
            line("知识库 · "+state(info.status[key])+" · 原始行 "+number(counts.raw)+" · 截断 "+number(counts.truncated)+" · 过滤 "+number(counts.filtered)+" · 接受行 "+number(counts.accepted));
            if(counts.rows)line("行过滤 · "+stages(counts.rows,{adapter:"适配器",time:"时效",authorization:"授权",safety:"安全",mapping:"映射",receipt:"发布回执",empty:"空视图",state:"事实状态",unmatched:"主题或片段不符",content:"正文不符"}));
            if(counts.fragments)line("知识库片段 · "+stages(counts.fragments,{accepted:"接受",cache:"缓存",citation:"指针",duplicate:"重复合并",full:"满额",budget:"超预算",invalid:"无效",reuse:"会话去重",denied:"复核失败",returned:"返回"})+" · 实际引用与采纳未知");
            continue;
          }
          const blocked = counts.filtered === undefined || counts.invalid === undefined ? undefined : counts.filtered - counts.invalid;
          line(labels[key]+" · "+state(info.status[key])+" · "+(counts.requested?"已调用适配器":row.cloud==="cache"?"复用结果":"未见请求")+" · 原始 "+number(counts.raw)+" · 权限或来源未核实 "+number(blocked)+" · 时效或内容无效 "+number(counts.invalid)+" · 库内截断 "+number(counts.truncated)+" · 入围 "+number(counts.accepted));
        }
        line("最终有效性过滤 "+number(info.invalid)+" · 重复 "+number(info.duplicate)+" · 会话去重 "+number(info.reused)+" · 排序或预算截断 "+number(info.truncated)+" · 返回 "+sources(info.returned)+" · Dream 写出 "+number(info.written)+" · 确认注入 "+number(info.injected)+" · 引用 "+number(info.cited)+" · Agent 自报采纳 "+number(info.agentUsed)+" · 人工确认采纳 "+number(info.used));
      }
      target.append(details);
    }
  } catch {
    if (select.value === host && token === revision) target.textContent = "无明细权限、未接入或暂时无法读取";
  }
}
async function postLocal(path, body) {
  const response = await apiFetch("/v1/" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw Error();
  return response.json();
}
const policyName=value=>({"agents.codex":"Codex","agents.claude":"Claude Code","agents.qoder":"Qoder","agents.cursor":"Cursor","agents.antigravity":"Antigravity",before_discovery_journal:"日记授权、证据或安全检查未通过",before_discovery_invalid_origin:"来源无效或早于授权",before_discovery_dws_copy:"钉钉原文重复",before_discovery_policy_or_risk:"来源权限或安全限制",before_discovery_privacy:"隐私检查未通过",before_discovery_unavailable:"无法验证原始证据",before_discovery_duplicate:"重复证据","dingtalk.group":"钉钉群聊","dingtalk.direct":"钉钉私聊","dingtalk.documents":"钉钉文档","dingtalk.minutes":"钉钉纪要","dingtalk.attachments":"钉钉附件","agents.documents":"Agent 交付件","agents.other":"其他 Agent",daily:"日记",manual:"手动归档",wiki:"本地 Wiki",ordinary:"普通",private:"私密",local:"仅本地",inherit:"继承",stop:"停止采集",manual_only:"手动规则",logic:"逻辑检测",ambiguous:"有疑义",semantic:"语义判断",inherited:"继承上级",corrected:"已纠正",local_only:"仅本地",permission_required:"受现有授权限制",collection_disabled:"采集已关闭",verify_at_send:"发送时复验权限",credential_or_unreadable:"凭据或无法核验",inference_denied:"未授权推理",no_input:"无新材料",single_evidence:"等待独立证据",invalid_grant_or_revision:"授权或版本已变化",conflict:"冲突",update:"可能涉及旧知识，需确认",no_conclusion:"没有共同支持的长期知识",transient:"仅有进度或短期状态",focus:"关注事项",interest:"兴趣",profile:"画像",skill:"技能",active:"生效中",partial:"部分完成",empty:"空跑",excluded:"已排除",waiting:"等待补充",linked:"已关联",truncated:"输出截断",invalid_format:"格式错误",invalid_evidence:"证据校验未通过",slice_deferred:"分片异常，等待重新分组",covered:"已有正式版本"}[value]||humanStatus(String(value).replace(/^agents[.]/,"")));
async function reviewConsole(box){
 box.textContent="正在核实权限与证据…";
 try{
 const [history,queue]=await Promise.all([read("dream/history"),read("dream/reviews")]);
 const refresh=async(path,body)=>{
 try{await postLocal(path,body);await reviewConsole(box);}catch{box.textContent="未完成操作，请刷新并核实证据、时限和权限。"}
 };
 const stats=history.items[0]?.counts;
 box.innerHTML='<h3>归纳历史与审核</h3><small>只显示当前身份可访问的本机记录。公开原文按共同主题归纳，包括已授权的普通私聊。私密内容不参与，参考内容不计作证据。</small><div class="review-counts">'+[["已发现",history.discovered],["连续完成",history.completed],["最近归纳话题",stats?.topics],["待审核",queue.items.filter(item=>item.state==="pending").length]].map(([name,value])=>'<span>'+name+'<b>'+(value??"—")+'</b></span>').join("")+'</div><div class="actions"><button data-refresh>刷新</button><button data-retry>复验失败项</button></div><div data-settings class="actions"></div><div data-queue></div><h4>最近运行</h4><div data-runs></div>';
 box.querySelector("[data-refresh]").onclick=()=>reviewConsole(box);
 box.querySelector("[data-retry]").disabled=!!history.disabled;
 box.querySelector("[data-retry]").onclick=()=>{if(confirm("复验可能调用模型和写入知识库。未知写入不会重发。"))refresh("dream/retry",{failed:true});};
 for(const [kind,on] of Object.entries(queue.settings)){
 const label=document.createElement("label");
 label.innerHTML='<input type="checkbox" '+(on?"checked":"")+'> 自动维护'+esc(policyName(kind));
 label.firstChild.onchange=event=>refresh("dream/reviews",{action:"configure",kind,enabled:event.target.checked});
 box.querySelector("[data-settings]").append(label);
 }
 for(const row of queue.items){
 const node=document.createElement("details");
 const pending=row.state==="pending",expired=row.expires<=Date.now(),remote=["update","conflict"].includes(row.kind);
 node.innerHTML='<summary>'+esc(policyName(row.kind))+' · '+esc(pending && expired?"需复核":policyName(row.state))+' · '+esc(new Date(row.at).toLocaleString())+'</summary><p>原内容　'+esc(row.before||"无")+'</p><p>新内容　'+esc(row.after||"证据矛盾，暂无可批准结论")+'</p><small>依据　'+esc(row.evidence.join(" / "))+'</small><div class="actions"></div>';
 for(const action of [pending?(expired?"renew":row.after?"approve":""):"","reject"].filter(Boolean)){
 const button=document.createElement("button");
 button.textContent=action==="renew"?"重新核实":action==="approve"?(remote?"批准写入知识库":"批准本地生效"):pending?"驳回":"撤回此依据";
 button.onclick=()=>{if(confirm(button.textContent+"？"+(action==="approve"&&remote?"仅核验新版本成功后才替换旧版本。":"")))refresh("dream/reviews",{id:row.id,expires:row.expires,action});};
 node.querySelector(".actions").append(button);
 }
 box.querySelector("[data-queue]").append(node);
 }
 const runs=box.querySelector("[data-runs]");
 if(!history.items.length)runs.textContent=history.disabled?"云归纳未启用，仍可维护本地上下文。":"尚无运行记录。";
 const terms=values=>Object.entries(values).map(([name,count])=>policyName(name)+" "+count).join(" · ")||"无";
 for(const [source,states] of Object.entries(history.bySource||{})){
 const line=document.createElement("p");
 line.textContent=policyName(source)+"　"+terms(states).replaceAll("insufficient","待补证").replaceAll("oversized","超长待审核");
 runs.append(line);
 }
 for(const row of history.items){
 const detail=document.createElement("details");
 detail.innerHTML="<summary>"+esc(new Date(row.at).toLocaleString())+"　"+esc(policyName(row.state==="pending"?"polling":row.state))+" · "+row.counts.eligible+" 条合格</summary><p>来源　"+esc(terms(row.sources))+"</p><p>原因　"+esc(terms(row.reasons))+"</p><p>模型 "+row.counts.model+" 次 · 参考 "+row.counts.references+" 条 · 关联 "+row.counts.linked+" 条</p><small>结束时　"+esc(policyName(row.originalState==="pending"?"polling":row.originalState))+" · 任务 / 回执　"+esc(row.jobs.map(job=>[job.state,job.receiptState].map(value=>policyName(value==="pending"?"polling":value)).join(" / ")).join("、")||"无")+"</small>";
 if(row.eligibleBySource) detail.insertAdjacentHTML("beforeend","<p>主题 "+row.counts.topics+(row.counts.jointCandidates==null?"":" · 多来源候选 "+row.counts.jointCandidates)+" · 共同送模请求 "+(row.counts.jointRequests??"—")+" · 联合引用结论（提交时） "+(row.counts.jointClaims??"—")+" · 可用　"+esc(terms(row.eligibleBySource))+" · 送模原文　"+esc(terms(row.sentBySource))+" · 待补证　"+esc(terms(row.waitingBySource))+"</p>");
 const trace=document.createElement("section");
 const labels={shared_title:"共同标题",shared_phrase:"共同短语",shared_keywords:"共同关键词",shared_terms:"共同词组",isolated:"未匹配主题",incident:"同一事件",queue:"队列",policy:"授权",filter:"筛选",coverage:"覆盖",recovery:"恢复",unchanged_evidence:"未新增独立证据",prior_review:"上轮待审核",prior_hold:"历史拦截",prior_delay:"等待重试",prior_paused:"此前暂停",prior_processing:"处理中",history_limit:"历史候选达上限",submitted:"已提交",same_origin:"同源复述",insufficient:"证据不足",unknown:"未知"};
 const label=code=>labels[code]||policyName(code);
 trace.textContent="批次 "+row.id+(row.steps==null?" · 历史缺少分组记录":row.omitted?" · 另有 "+row.omitted+" 条省略":"");
 for(const [index,step] of (row.steps||[]).entries()){
 const line=document.createElement("details"),summary=document.createElement("summary"),body=document.createElement("p");
 const job=row.jobs[step.jobIndex];
 summary.textContent="组 "+(index+1)+" · "+label(step.basis)+" · "+step.size+" 条 · "+(step.requests?step.requests+" 次请求，送模 "+step.sent+" 条":"未送模")+" · "+label(step.outcome)+(job?" / "+label(job.state):"");
 body.style.overflowWrap="anywhere";
 body.textContent="历史待补 "+step.historical+" · 通过 "+step.accepted+" · 淘汰 "+step.rejected+" · "+step.checks.join("、")+"　材料 "+step.materials.map((handle,position)=>handle+(step.sentPositions.includes(position)?"（已送）":"")).join("、")+(step.materials.length<step.size?" 等":"");
 line.append(summary,body);trace.append(line);
 }
 detail.append(trace);
 runs.append(detail);
 }
 }catch{box.textContent="当前身份无法读取归纳与审核记录。";}
}
let selectedFinding="";
async function policyPanel(box,privacyPage) {
  box.textContent="正在读取本机策略…";
  try {
    const response=await apiFetch("/v1/privacy");
    if(!response.ok)throw Error();
    const current=await response.json();
    async function apply(patch) {
      const request={version:current.version,patch};
      try{
        const view=await postLocal("privacy",{...request,preview:true});
        const expanded=view.effective.filter((item,index)=>item.sync&&!current.effective[index].sync).map(item=>item.source);
        let warning="保存后立即生效。未发任务会重新核实权限。";
        if(expanded.length)warning+=" 可自动同步的来源 "+expanded.join("、")+"。";
        if(view.privacy.enabled && view.privacy.semantic)warning+=" "+view.warning;
        if(view.privacy.syncPrivate)warning+=" 已确认私密内容可在原有授权内自动同步。";
        if(patch.rule)warning+=" 当前操作 "+policyName(patch.rule.scope)+"，范围 "+patch.rule.id.slice(0,12)+"。不会补传历史。";
        if(patch.source){const item=view.effective.find(entry=>entry.source===patch.source);warning+=" "+policyName(item.source)+" · "+(item.collect?"采集":"停采")+" · "+(item.sync?"允许实时同步":"不实时同步")+" · Dream "+({active:"主动归纳",reference:"按需参考",off:"不参与"})[item.dream];}
        if(patch.source && current.effective.find(entry=>entry.source===patch.source).needsGrant && patch.options.dream && patch.options.dream!=="off")warning+=" 确认授权该来源从现在开始参与 Dream，仅处理新增消息，不补传历史。";
        if(!confirm(warning))return;
        await postLocal("privacy",request);
        await policyPanel(box,privacyPage);
      }catch{alert("保存失败，配置或授权可能已变化，请刷新。")}
    }
    const toggle=(key,title,on)=>'<label><input type="checkbox" data-key="'+key+'" '+(on?"checked":"")+'>'+title+'</label>';
    const values=node=>Object.fromEntries([...node.querySelectorAll("input[data-key]")].map(input=>[input.dataset.key,input.checked]));
    if(privacyPage){
      const labels={enabled:"开启私密检测",logic:"开启逻辑检测",semantic:"开启语义检测",syncPrivate:"允许私密内容自动同步"};
      box.innerHTML='<h3>隐私与同步</h3><div class="policy-row">'+Object.entries(labels).map(([key,title])=>toggle(key,title,current.privacy[key])).join("")+
        '</div><p data-help></p><p>'+esc(current.warning)+'</p><button type="button" data-save>预览并保存隐私设置</button> <button type="button" data-records>查看判定与纠正</button><div data-list></div>';
      box.insertAdjacentHTML("beforeend",'<div class="policy-row"><strong>指定范围</strong><select aria-label="选择范围" data-object></select><select aria-label="范围规则" data-rule><option value="private">私密</option><option value="local">仅本地</option><option value="stop">停止采集</option><option value="inherit">恢复继承</option></select><button data-mark disabled>预览范围</button></div><p data-meter>正在查询隐私用量…</p>');
 const select=box.querySelector("[data-object]");
 read("privacy/scopes").then(rows=>{
 if(!rows.length)select.add(new Option("尚无可选对象",""));
 for(const row of rows)select.add(new Option(policyName(row.source)+" · "+(row.label?row.label+" · ":"")+row.kind+" · "+row.id.slice(0,10)+" · "+policyName(row.rule)+" ("+row.count+")",row.id));
 if(selectedFinding){select.value=selectedFinding;selectedFinding="";box.querySelector("[data-records]").click();}
 box.querySelector("[data-mark]").disabled=!rows.length;
 }).catch(()=>select.add(new Option("无明细权限","")));
 box.querySelector("[data-mark]").onclick=()=>apply({rule:{id:select.value,scope:box.querySelector("[data-rule]").value}});
 const meter=box.querySelector("[data-meter]");
 read("usage/summary?kind=model&purpose=privacy").then(({summary})=>{
 meter.textContent="隐私判断　调用 "+summary.calls+" · 失败 "+summary.failed+" · 重试 "+summary.retries+" · 缓存 "+summary.cache+" · 已知 Token "+(summary.known.total.sum??"—")+" · 总量未知 "+summary.known.total.missing+" 次";
 }).catch(()=>meter.textContent="暂无用量访问权限");
box.insertAdjacentHTML("beforeend",'<details><summary>自定义敏感词 · 已设 '+Number(permState?.controls?.sensitiveTermsCount||0)+' 条</summary><p>每行一个词。为避免暴露，现有词不回显。保存将替换整个词表。</p><textarea aria-label="新敏感词" rows="3" autocomplete="off"></textarea><button data-terms>替换词表</button> <button data-clear>清空词表</button></details>');
 const saveTerms=async clear=>{
 const words=clear?[]:[...new Set(box.querySelector("textarea").value.split(/\r?\n/).map(value=>value.trim()).filter(Boolean))];
 if(!clear&&!words.length)return;
 if(!confirm("覆盖原有词表，保存 "+words.length+" 条。移除限制可能扩大后续自动发送范围。"))return;
 try{permState=await postLocal("preferences",{revision:permState.revision,patch:{controls:{sensitiveTerms:words}}});await policyPanel(box,true);}catch{alert("未保存，请检查权限或重新载入配置。")}
 };
 box.querySelector("[data-terms]").onclick=()=>saveTerms(false);
 box.querySelector("[data-clear]").onclick=()=>saveTerms(true);
      function refresh(){
        const state=values(box);
        for(const key of ["logic","semantic"])box.querySelector('[data-key="'+key+'"]').disabled=!state.enabled;
        box.querySelector("[data-help]").textContent=!state.enabled||(!state.logic&&!state.semantic)?"仅按手动标记判定。已有标记继续有效。":!state.logic?"所有符合权限的新材料都可能调用语义模型，调用量会增加。":"优先本地判断，有疑义且获得授权时才使用语义模型。";
      }
      box.onchange=refresh;
      refresh();
      box.querySelector("[data-save]").onclick=()=>apply({privacy:values(box)});
      box.querySelector("[data-records]").onclick=async()=>{
        const list=box.querySelector("[data-list]");
        const reply=await apiFetch("/v1/privacy/records");
        if(!reply.ok){list.textContent="当前身份没有明细权限。";return;}
        const rows=await reply.json();
        list.textContent=rows.length?"":"尚无判定记录。";
        for(const row of rows.sort((left,right)=>Number(right.id===select.value)-Number(left.id===select.value)||right.at-left.at).slice(0,50)){
          const node=document.createElement("div");
          node.className="policy-row";
          node.innerHTML="<strong>"+esc(policyName(row.source)+" · "+row.id.slice(0,10))+"</strong>"+esc(({private:"私密",ordinary:"普通",pending:"暂按私密",blocked:"已拦截"})[row.result]+" · "+policyName(row.reason))+
            '<select aria-label="标记"><option value="private">标记私密</option><option value="ordinary">纠正为普通</option><option value="local">仅本地</option><option value="inherit">恢复继承</option></select><button type="button">预览标记</button>';
          node.querySelector("button").onclick=()=>apply({rule:{id:row.id,scope:node.querySelector("select").value}});
          list.append(node);
        }
      };
    }else{
      box.innerHTML="<h3>Dream 处理范围</h3><p>同步关闭后实时和夜间均不自动外发。生效范围仍受宿主、目标和原有授权限制。</p>";
      const priority=source=>source==="dingtalk.group"?0:source==="dingtalk.direct"?1:2;
      const modes={active:"主动归纳",reference:"按需参考",off:"不参与"};
      for(const item of [...current.effective].sort((left,right)=>priority(left.source)-priority(right.source))){
        const node=document.createElement("div");
        node.className="policy-row";
        node.innerHTML="<strong>"+esc(policyName(item.source))+"</strong>"+toggle("collect","采集",item.configured.collect)+toggle("sync","自动同步",item.configured.sync)+
          '<label>Dream 参与方式 <select aria-label="Dream 参与方式"><option value="active">主动归纳</option><option value="reference">按需参考</option><option value="off">不参与</option></select></label><button type="button">预览保存</button><small>'+
          esc("Dream 生效方式 · "+modes[item.dream]+" · "+(item.collect?"可采集":"停止采集")+" · "+(item.sync?"发送前复验":"不实时同步")+" · "+policyName(item.reason))+"</small>";
        const mode=node.querySelector("select");
        if(item.referenceOnly)mode.options[0].remove();
        mode.value=item.referenceOnly&&item.configured.dream==="active"?"reference":item.configured.dream;
        if(item.manualOnly){
          mode.closest("label").replaceWith("Dream 不参与");
          node.querySelector('[data-key="sync"]').closest("label").remove();
          mode.value="off";
        }
        const original=mode.value;
        const save=authorize=>apply({source:item.source,options:{...values(node),...(mode.value!==original||authorize?{dream:mode.value}:{})}});
        const button=node.querySelector("button");
        button.onclick=()=>save(false);
        if(item.needsGrant){
          const grant=document.createElement("button");
          grant.type="button";
          grant.textContent="预览授权 · 从现在开始";
          grant.onclick=()=>save(true);
          node.querySelector("small").before(grant);
          const refresh=()=>{
            const enabled=mode.value!=="off";
            grant.hidden=!enabled;
            grant.disabled=![...node.querySelectorAll("input")].every(input=>input.checked);
            button.hidden=enabled&&mode.value!==original;
          };
          node.onchange=refresh;
          refresh();
        }
        box.append(node);
      }
    }
  }catch{box.textContent="当前后台未提供策略或授权已变化。";}
}
function hostPanel() {
  const panel=byId("document-search");panel.replaceChildren();
  if(permState.documentSearch)for(const [key,title] of Object.entries({docSearch:"文档关键词搜索",aiSearch:"允许单次 AI 主题补查（默认不请求）",keywordRead:"按需读取局部正文"})){
    const label=document.createElement("label"),toggle=document.createElement("input");
    toggle.type="checkbox";toggle.checked=permState.documentSearch[key]===true;
    toggle.onchange=async()=>{toggle.disabled=true;try{
      if(!byId("discard").disabled)throw Error();
      permState.documentSearch=await postLocal("plugins/dingtalk-dws/search",{key,enabled:toggle.checked});
    }catch{toggle.checked=!toggle.checked;alert("设置未保存，请处理草稿或重新载入")}finally{toggle.disabled=false}};
    label.append(toggle,title);panel.append(label);
  }
  const mode = permState.pluginMode;
  byId("plugin-mode").textContent = mode === "live" ? "实时采集 · 切为轮询" : "轮询采集 · 切为实时";
  byId("plugin-mode").onclick = async () => {
    if (!byId("discard").disabled) return alert("请先处理设置草稿");
    if (!confirm("更改钉钉采集方式可能立即联网并拉取消息，继续？")) return;
    try {
      await postLocal("plugins/dingtalk-dws/mode", { mode: mode === "live" ? "poll" : "live" });
      await permissions();
    } catch {
      alert("无法切换，请检查插件授权");
    }
  };

  const root = byId("hosts");
  root.innerHTML =
    '<h3>Agent 权限</h3><p>只可收紧全局权限。私密内容遵循隐私与同步设置。保存后从下一次事件起生效，接入需通过 CLI 完成。</p><select aria-label="选择宿主" id="host">' +
    Object.entries({codex:"Codex",claude:"Claude Code",cursor:"Cursor",qoder:"Qoder",antigravity:"Antigravity"})
      .map(([key,label]) => '<option value="'+key+'">'+label+'</option>').join("") +
    '</select> <button id="inspect-host">重新读取</button><div id="host-access"></div>';
  const target=byId("host-access"),select=byId("host");
  let serial=0;
  function summary(data){
    return names[data.mode]+" · 对话"+names[data.chat]+" · 文档"+names[data.documents]+" · 召回"+(names[data.strategy]||"未知");
  }
  async function inspect(){
    const host=select.value, serialNow=++serial;
    target.textContent="正在核对权限…";
    if(!permState.hosts){target.textContent="当前身份未启用宿主接口";return;}
    try{
      const data=await postLocal("hosts",{host,flags:{}});
      if(serialNow!==serial)return;
      target.innerHTML="<p><strong>"+esc(select.selectedOptions[0].text)+"</strong> · "+esc(data.status.split(" / ")[0])+" · "+(host==="antigravity"?"仅用户输入":host==="cursor"?"提示词与回复事件":host==="qoder"?"事件与用户转录":"事件与对话转录")+"</p>";
      if(!data.connected){target.innerHTML+="<p>未接入 · 暂无生效权限</p>";return;}
      if(host==="codex"&&data.diagnostics){
        const diag=data.diagnostics;
        const labels={started:"会话已开始",prompt:"已收到输入事件",reply:"已收到回复事件",received:"已收到事件",disabled:"已关闭",no_path:"未提供路径",unverified:"可读，尚未解析新消息",active:"已解析消息",pending:"等待读取完整记录",invalid:"记录异常",unavailable:"转录不可用",missing:"文件未就绪",unreadable:"无读取权限",session_metadata:"会话头不匹配",thread_mapping:"线程映射未验证",continuity:"文件连续性未验证",path_rejected:"路径未通过校验",invalid_file:"文件类型或链接异常",read_error:"读取失败",unpaired:"缺少轮次",turn_conflict:"轮次或消息标识冲突"};
        const label=value=>esc(labels[value]||value);
        const when=value=>esc(new Date(value).toLocaleString());
        target.innerHTML+="<details id='codex-diagnostics'"+(diag.unresolved?" open":"")+"><summary>逐会话诊断 · "+diag.sessions.length+" 个会话 · "+diag.unresolved+" 项未恢复</summary><p>按最近事件更新，非实时探测。升级前事件无逐会话详情。</p>"+diag.sessions.map(row=>"<p>"+esc(row.session)+" · "+when(row.updatedAt)+" · Hook："+label(row.hook)+" · 转录："+label(row.transcript)+(row.failure?" · "+label(row.failure)+" "+when(row.failedAt)+(row.recoveredAt?" · 已恢复 "+when(row.recoveredAt):" · 待验证"):"")+"</p>").join("")+"</details>";
      }
      target.innerHTML+="<p>"+(Object.keys(data.override).length?"自定义":"继承全局")+" · 生效上限 "+summary(data)+"</p>";
      target.innerHTML+="<p>智能模式先查本机再查云端，并行模式同时检索。两者都会从当前问题提取简短主题词发往获准的云库，即使本机已有匹配。有效缓存可复用。仅本机和关闭模式不会自动外发检索词。</p>";
      const patch={};
      const actions=document.createElement("div");
      const labels={chat:"对话",documents:"文档",mode:"模式",recall:"自动召回",results:"条数",tokens:"估算 token",minutes:"缓存分钟",localMs:"本地毫秒",cloudMs:"云端毫秒"};
      for(const [key,label,values] of [["chat","对话采集",["on","off"]],["documents","文档归档",["on","off"]],["mode","自动化",["local","search","manual","auto"]],["recall","自动召回",["off","local","smart","parallel"]]]){
        const field=document.createElement("label");
        field.textContent=label+" ";
        const input=document.createElement("select");
        input.id="host-"+key;
        const initial=key==="recall"&&data.override[key]==="on"?"local":data.override[key];
        if(!initial)input.add(new Option("继承",""));
        for(const value of values)input.add(new Option(names[value],value));
        input.value=initial||"";
        input.onchange=()=>{
          if(input.value && input.value!==initial)patch[key]=input.value;
          else delete patch[key];
          save.disabled=!Object.keys(patch).length;
        };
        field.append(input);
        target.append(field," ");
      }
      for(const [key,value] of Object.entries(data.limits||{})){
        const field=document.createElement("label"),input=document.createElement("input");
        field.textContent=labels[key]+" ";
        input.type="number";input.value=value;input.id="host-"+key;input.style.width="6em";
        input.onchange=()=>{
          if(input.valueAsNumber===value)delete patch[key];else patch[key]=input.valueAsNumber;
          save.disabled=!Object.keys(patch).length;
        };
        field.append(input);target.append(field," ");
      }
      async function submit(flags){
        const request={host,flags,revision:data.revision};
        const current=++serial;
        target.querySelectorAll("select,button").forEach(control=>control.disabled=true);
        try{
          const after=await postLocal("hosts",{...request,preview:true});
          if(current!==serial)return;
          if(confirm(select.selectedOptions[0].text+" · "+(flags.inherit?"恢复继承":Object.entries(flags).map(([key,value])=>labels[key]+(names[value]||value)).join("、"))+"\n生效上限："+summary(data)+" → "+summary(after)+"\n下一次事件起生效。确认保存？"))
            await postLocal("hosts",request);
          if(current===serial)inspect();
        }catch{if(current===serial)target.textContent="保存未确认，策略或接入可能已变化，请重新读取。";}
      }
      const save=document.createElement("button"),inherit=document.createElement("button");
      save.textContent="预览并保存";save.disabled=true;save.onclick=()=>submit({...patch});
      inherit.textContent="恢复继承";inherit.disabled=!Object.keys(data.override).length;inherit.onclick=()=>submit({inherit:true});
      actions.append(save,inherit);target.append(actions);
      const stats=data.recallStats;
      if(stats){
        const reasons={no_question:"无问题",inapplicable:"不适用",privacy:"隐私",denied:"无权",no_authorized_candidates:"无可授权候选",no_candidates:"无候选",no_match:"无匹配",reuse:"复用",limit:"上限",timeout:"超时",error:"异常",history:"历史追问",preference:"偏好",task:"新任务",error_hit:"错误复现"};
        const panel=document.createElement("section");
        panel.innerHTML="<h4>召回效果 · 最近 "+stats.total+" 次（最多 500 次）</h4><p>自动 "+stats.automatic+" · 主动 "+(stats.total-stats.automatic)+" · 跳过 "+(stats.total-stats.searched)+" · 实际检索 "+stats.searched+" · 本地命中 "+stats.local+"/"+stats.searched+" · 云检索 "+stats.cloud+" · 缓存 "+stats.cached+" · 无返回 "+stats.empty+"</p><p>Hook 返回约 "+stats.tokens+" token · 宿主实际注入和引用未知。启动画像及物理请求见用量。</p><details><summary>最近 20 次召回</summary>"+stats.recent.map(row=>"<p>"+esc(new Date(row.at).toLocaleString())+" · "+(row.channel==="automatic"?"自动":"主动")+" · "+esc(reasons[row.reason]||"未知")+" · 候选 "+row.candidates+" · 本地 "+row.local+" · 云端 "+esc(({none:"未查",cache:"复用",denied:"无权",requested:"查询",partial:"部分可用",unavailable:"未就绪",privacy:"隐私或无安全主题",error:"异常",timeout:"超时"})[row.cloud]||"未知")+(row.cached?" · 缓存":"")+" · 返回 "+row.returned+" 条 · "+row.tokens+" token</p>").join("")+"</details>";
        if(stats.dream){
          const d=stats.dream,usage=document.createElement("p");
          usage.textContent="Dream 累计按结论计次 · 命中 "+d.matched+"（含云端 "+d.cloud+"） · 返回 "+d.returned+"（含自动召回 "+d.hook+"） · Hook 写出 "+d.written+" · 确认注入 "+d.injected+" · 引用 "+d.cited+" · Agent 回执 "+d.received+"（自报引用 "+d.agentCited+"，自报采纳 "+d.agentUsed+"） · 人工确认采纳 "+d.used+"。各项独立计数，未反馈的使用情况未知。";
          panel.append(usage);
        }
        target.append(panel);
      }
    }catch{if(serialNow===serial)target.textContent="宿主权限不可用，请重新读取。";}
  }
  select.onchange=inspect;
  byId("inspect-host").onclick=inspect;
  inspect();
}
const scenarios = [
  "私聊附件",
  "群聊消息",
  "普通日记",
  "Agent 定稿",
  "原创 Wiki",
  "任务轨迹",
  "私密内容",
  "私聊消息",
  "群聊文档",
  "群聊纪要",
];
byId("scenario").replaceChildren(
  ...scenarios.map((name, index) => new Option(name, String(index))),
);
function effect(values, index) {
  if (index === 6) return "仅本机 · 私密内容不会外发。";
  if (!values.mode) return "请先选择归档方式。";
  if (values.defaultScope === "private") return "仅本机 · 本例按默认私密范围处理。";
  if ([0, 1, 7, 8, 9].includes(index)) {
    if (permState.dingtalk === "disabled") return "未采集 · 钉钉插件停用。";
    if (values.dingtalk !== "auto") return "仅本机 · 钉钉未开启自动归档。";
    const channel = values[[0, 7].includes(index) ? "channels.direct" : "channels.groups"];
    if (channel === "legacy") return "沿用旧策略 · 请核对既有来源权限。";
    if (channel === "local") return "仅本机 · 所属会话没有外发权限。";
    const material = { 0: "attachments", 8: "channels.documents", 9: "channels.minutes" }[index];
    if (material && values[material] === "local") return "仅本机 · 未授权该材料。";
    if (!channel || (material && (!values[material] || values[material] === "legacy")))
      return "沿用旧策略 · 实际外发取决于来源的既有授权。";
  }
  if (
    index === 2 &&
    values.enabled === "true" &&
    values.cloud === "true" &&
    ["auto", "manual"].includes(values.mode) &&
    (values.mode === "manual" || values["controls.daily"] === "local")
  )
    return "日记不即时发送，但授权的 Dream 可独立归纳并写库。";
  if (values.mode !== "auto") return "不自动发送 · 当前归档方式不允许自动写入。";
  if (index === 2 && values["controls.daily"] !== "auto")
    return "不即时发送 · Dream 独立运行，归纳权限需另行核对。";
  if (
    (index === 3 && values.agent !== "auto") ||
    (index === 4 && values["controls.wiki"] !== "auto")
  )
    return "仅本机 · 自动处理路径已关闭。";
  if (index === 5 && values["controls.skillReview"] !== "auto")
    return "等待手动授权 · 轨迹不会自动送抽。";
  if (!permState.credentialsConfigured) return "连接未就绪 · 补齐凭据及空间后，合格内容可能外发。";
  if (index === 5) return "允许送抽 · 只处理完整且获准的轨迹，技能需另行审批启用。";
  if (index === 0 || index === 3)
    return permState.knowledgeConfigured
      ? "允许上传原件 · 还需校验来源、版本、格式和敏感信息。"
      : "知识库未配置，原件无法自动上传。";
  return "允许发送合格内容到模型分流 · 仍需来源授权与目标资源就绪。";
}
function scenario(values) {
  const index = Number(byId("scenario").value);
  const current = { ...values };
  for (const key of Object.keys(current)) current[key] = String(saved(key));
  byId("impact").textContent =
    "已保存　" + effect(current, index) + "\n草稿　　" + effect(values, index);
}
function preview() {
  const values = Object.fromEntries(new FormData(perm("form"))),
    patch = {},
    changes = [],
    extra = {};
  for (const [name, value] of Object.entries(values)) {
    if (value === String(saved(name)) || value === "legacy") continue;
    if (Object.hasOwn(extraFields, name)) {
      extra[name] =
        name === "time"
          ? value
          : ["enabled", "cloud"].includes(name)
            ? value === "true"
            : Number(value);
      changes.push(
        extraFields[name] +
          "　" +
          (names[saved(name)] || saved(name)) +
          " → " +
          (names[value] || value),
      );
      continue;
    }
    const [group, key] = name.split(".");
    if (key) (patch[group] ??= {})[key] = value;
    else patch[name] = value;
    changes.push(
      (fields.find((field) => field[0] === name)?.[1] ||
        { mode: "模式", defaultScope: "默认范围", dingtalk: "钉钉" }[name]) +
        " " +
        (names[saved(name)] || saved(name)) +
        " → " +
        (names[value] || value),
    );
  }
  scenario(values);
  byId("draft-count").textContent = changes.length
    ? changes.length + " 项草稿"
    : "没有待保存的更改";
  byId("preview").hidden = !changes.length;
  byId("preview").textContent =
    changes.join("　·　") +
    "。" +
    (values.mode === "auto" ? "授权的普通内容可自动发送到模型并写库。" : "") +
    (values.cloud === "true" && values.enabled === "true" ? "已授权的日记可参与云端归纳。" : "") +
    "私密内容受单独授权限制。";
  perm("save").disabled = (permBusy && changes.length > 0) || !changes.length || !values.mode;
  byId("discard").disabled = !changes.length;
  return { revision: permState.revision, ...(Object.keys(patch).length ? { patch } : {}), extra };
}
byId("discard").onclick = () => {
  permState = undefined;
  permissions();
};
perm("form").onchange = () => {
  if (permState) preview();
};
perm("form").onsubmit = (event) => {
  event.preventDefault();
  const patch = preview();
  if (!perm("save").disabled && confirm(byId("preview").textContent + " 保存后请手动重启后台。"))
    permissions("/v1/preferences", patch);
};
function settings() {
  show("permissions");
  const state = permState;
  if (!state) return;
  const cards = byId("tab-permissions").querySelectorAll(".card");
  cards[0].hidden = ![1, 3, 5, 6].includes(part);
  cards[1].hidden = part !== 0;
  cards[2].hidden = true;
  for (const [name, index] of Object.entries({
    policyForm: 1,
    schedule: 3,
    privacy: 5,
    retrieval: 6,
  }))
    byId(name).hidden = part !== index;
  byId("extra").innerHTML =
    '<div id="settings-head"><h2>' +
    sections[4][part] +
    '</h2><span class="pill">' +
    (state.pending ? "已保存 · 待重启加载" : "配置与启动时一致") +
    "</span><small>" +
    (state.v3 && state.mode && state.mode !== "legacy" ? "已保存 · " : "") +
    esc(archiveModeLabel(state)) +
    "　" +
    esc(names[state.defaultScope]) +
    "</small></div>";
  if (part === 0)
    byId("extra").innerHTML +=
      '<div class="card">' +
      ["凭据及空间", "记忆库", "知识库", "双模型分流", "云检索"]
        .map(
          (label, index) =>
            '<div class="field"><span>' +
            label +
            "</span><b>" +
            ([
              "credentialsConfigured",
              "memoryConfigured",
              "knowledgeConfigured",
              "routing",
              "retrieval",
            ].map((key) => state[key])[index]
              ? "已配置"
              : "未就绪") +
            "</b></div>",
        )
        .join("") +
      "</div>";
  if(part===2 || part===3 || part===5){
    const box=document.createElement("div");
    box.id="policy-controls";
    box.className="card";
    byId("extra").append(box);
    policyPanel(box,part===5);
  }
  if (part === 2) {
    show("plugins");
    refreshPlugins();
    byId("extra").insertAdjacentHTML("beforeend", '<div class="card" id="hosts"></div>');
    hostPanel();
  }
  if (part === 3) {
    refreshMemories();
    byId("tab-permissions").append(byId("dream-tools"));
    byId("dream-tools").hidden = false;
 const box=document.createElement("div");box.className="card";box.id="review-console";
 byId("extra").append(box);reviewConsole(box);
  }
  if (part === 4) {
    byId("extra").innerHTML +=
      '<div class="card"><p>事实规则 ' +
      (state.factRule ? "已绑定" : "未配置") +
      "　画像规则 " +
      (state.profileRule ? "已绑定" : "未配置") +
      "　技能规则 " +
      (state.skillRule ? "已绑定" : "未配置") +
      '</p><div id="skills"></div></div>';
    skillPanel();
  }
  if (part === 7) {
    show("logs");
    refreshLogs();
    byId("extra").innerHTML +=
      "<p>修改后在终端运行 <code>pctx restart</code>，重新加载后台配置。</p>";
  }
}
async function go(target, section = 0, keep = false, context = {}) {
  clearTimeout(historyTimer);
  historyCursor = "";
  document.body.dataset.page = String(target);
  (target === 0 ? byId("search-slot") : document.querySelector("header")).prepend(byId("search"));
  const token = ++revision;
  byId("dream-output").textContent = "";
  byId("q-result").textContent = "";
  usageGeneration++;
  memoryRequest++;
  page = target;
  part = section;
  offset = 0;
  byId("dream-tools").hidden = true;
  byId("tab-memories").prepend(byId("dream-tools"));
  byId("extra").replaceChildren();
  document.querySelectorAll(".panel").forEach((panel) => panel.classList.remove("active"));
  nav
    .querySelectorAll("button")
    .forEach((button, index) => button.classList.toggle("active", page === index));
  byId("heading").textContent = pages[page];
  byId("sub").scrollLeft = 0;
  byId("sub").replaceChildren(
    ...sections[page].map((name, index) => {
      const button = document.createElement("button");
      button.textContent = name;
      button.setAttribute("aria-pressed", String(part === index));
      button.classList.toggle("active", part === index);
      button.onclick = () => go(page, index, true);
      return button;
    }),
  );
  byId("sub").querySelector(".active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  if (!keep) for (const key of ["from", "to", "keyword", "source", "state"]) byId(key).value = "";
  window.scrollTo(0, 0);
  try {
    if (!page || page === 2) {
      if (!page) show("home");
      else {
        if (part === 4) {
          show("inbox");
          refreshInbox();
        }
        if (part === 7) {
          show("traces");
        }
        show("history");
      }
      await timeline(token);
      if (page === 2 && part === 7) recallDetails();
    } else if (page === 1) {
      byId("extra").innerHTML =
        '<div class="card"><div class="row"><strong>本机 · ' +
        sections[1][part] +
        "</strong>" +
        ([0, 2].includes(part) ? '<button id="cloud">按需读取云画像 ↗</button>' : "") +
        "</div><p>" +
        [
          "本人信息与工作偏好 · 云画像仅在主动读取时访问百炼。",
          "近期持续关注的事项与活跃信号。",
          "本机兴趣主题",
          "下方为本机索引。云端仅显示当前用户事实项目中的有效记忆。",
          "下方为本机 Wiki。云端按当前关联库分页列出文件，包含其他来源上传。",
          "下方为本地技能。云端仅显示已启用且版本核验通过的技能。",
          "按最近修改时间排列。",
        ][part] +
        '</p><div hidden id="remote"></div><div id="topics"></div></div>';
      if ([3, 4, 5].includes(part)) directory({ 3: "memory", 4: "knowledge", 5: "skill" }[part]);
      if ([0, 2].includes(part))
        byId("cloud").onclick = async () => {
          const box = byId("remote");
          box.hidden = false;
          box.textContent = "正在核验云端权限…";
          try {
            const result = await apiFetch("/v1/cloud/profile", { method: "POST" });
            if (!result.ok) throw Error();
            box.innerHTML =
              "<h2>百炼云端 · 画像与兴趣</h2>" + profileFields((await result.json()).fields);
            setTimeout(() => {
              box.textContent = "";
              box.hidden = true;
            }, 30000);
          } catch {
            box.textContent = "无法读取，请核对本人身份、画像规则和云端权限。";
          }
        };
      if (part === 2) {
        const data = await read("memories");
        if (token === revision) {
          byId("topics").innerHTML =
            data.interests?.topics
              ?.map((topic) => '<span class="pill">' + esc(topic) + "</span>")
              .join("") || "未记录兴趣，请先更新本机兴趣主题。";
        }
        return;
      }
      show("memories");
      byId("mem-kind").value = ["__hot__", "__hot__", "", "", "wiki", "skill", "daily"][part];
      byId("mem-kind").closest(".card").hidden = part < 2;
      if (part < 2) selectedMemKey = part ? "__active__" : "__profile__";
      await refreshMemories();
    } else if (page === 3) {
      show("usage");
      usageForm.reset();
      usageForm.elements.kind.value = ["all", "model", "memory", "knowledge", "all"][part];
      if (context.trace) {
        usageForm.elements.trace.value = context.trace;
        usageForm.elements.from.value = context.day;
        usageForm.elements.to.value = new Date(Date.parse(context.day) + 86400000)
          .toISOString()
          .slice(0, 10);
        usageForm.closest("details").open = true;
      }
      if (part === 4) usageForm.elements.view.value = "attempt";
      usageRefresh();
    } else {
      settings();
      if (!permState) await permissions();
    }
  } catch {
    if (token === revision) byId("extra").textContent = "读取本机数据失败，请检查后台连接与权限。";
  }
}
refreshHealth().catch(() => (byId("health-status").textContent = "本机服务不可用"));
go(0);
`;
