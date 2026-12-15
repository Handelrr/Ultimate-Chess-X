const PIECE_SYMBOLS = {
  w: { K: "♔", Q: "♕", R: "♖", B: "♗", N: "♘", P: "♙", C:"C", H:"H", S:"S", V:"V", J:"J", M:"M", L:"L", X:"" },
  b: { K: "♚", Q: "♛", R: "♜", B: "♝", N: "♞", P: "♟", C:"C", H:"H", S:"S", V:"V", J:"J", M:"M", L:"L", X:"" },
  r: { K: "♔", Q: "♕", R: "♖", B: "♗", N: "♘", P: "♙", C:"C", H:"H", S:"S", V:"V", J:"J", M:"M", L:"L", X:"" },
  g: { K: "♚", Q: "♛", R: "♜", B: "♝", N: "♞", P: "♟", C:"C", H:"H", S:"S", V:"V", J:"J", M:"M", L:"L", X:"" },
  u: { K: "♔", Q: "♕", R: "♖", B: "♗", N: "♘", P: "♙", C:"C", H:"H", S:"S", V:"V", J:"J", M:"M", L:"L", X:"" }
};

let BOARD_W = 8, BOARD_H = 8; // changed by Dev Mode board-size buttons (8x8=64, 8x16=128, 16x16=256)
const FILES = ["a","b","c","d","e","f","g","h","i","j","k","l","m","n","o","p"];
const TEAM_ORDER = ["w","b","r","g","u"];
const TEAM_NAME = {w:"White", b:"Black", r:"Red", g:"Green", u:"Blue"};
const TEAM_DIR = {w:-1, b:1, r:-1, g:1, u:-1}; // pawn direction: -1 = up the board, +1 = down
const TEAM_CLASS = {w:"white", b:"black", r:"red", g:"green", u:"blue"};
// Corner-dot colours for the special (fixed-icon) pieces: white/black/red/green/blue.
const TEAM_DOT_COLOR = {w:"#f5f5f5", b:"#1a1a1a", r:"#ff4444", g:"#22ff66", u:"#4488ff"};
// Dev-only hero pieces. S and M occupy multiple squares via invisible "hull" (type X) pieces.
const CUSTOM_PIECES = {
  C:{img:"cannon.png", name:"Cannon"},
  H:{img:"helicopter.png", name:"Helicopter"},
  S:{img:"stardestroyer.png", name:"Star Destroyer", footprint:[[0,0],[0,1],[0,2],[1,0],[1,1],[1,2]]},
  V:{img:"humvee.png", name:"Humvee"},
  J:{img:"juliuscaesar.png", name:"Julius Caesar"},
  M:{img:"megatron.png", name:"Megatron", footprint:[[0,0],[0,1],[1,0],[1,1]]},
  L:{img:"nukelauncher.png", name:"The Dictator"}
};
function teamsOnBoard(bd){ const s=new Set(); for(const row of bd) for(const p of row) if(p) s.add(p.color); return TEAM_ORDER.filter(c=>s.has(c)); }
// ---- Multi-square pieces: one piece, many squares ----
// A Star Destroyer / Megatron is stored as an ANCHOR piece plus invisible
// hull (type "X") pieces sharing its hullId. Any square the ship covers
// (anchor or hull) must behave as THE SHIP, not as a dead square.
function footprintOffsets(piece){
  return (piece && CUSTOM_PIECES[piece.type] && CUSTOM_PIECES[piece.type].footprint) || [[0, 0]];
}
function footprintCells(r, c, piece){
  return footprintOffsets(piece).map(([dr, dc]) => ({ r: r + dr, c: c + dc })).filter(p => inBounds(p.r, p.c));
}
// A multi-square piece may only land where its WHOLE footprint fits on the
// board. Without this, a ship can slide so its footprint hangs off the edge:
// only the in-bounds squares light up, but the image still draws full-width
// and spills past the border.
function footprintFitsAt(r, c, piece){
  return footprintOffsets(piece).every(([dr, dc]) => inBounds(r + dr, c + dc));
}

// A giant piece moves its WHOLE footprint, so the whole DESTINATION footprint
// must be clear — not just the anchor square. Without this, a ship could slide
// so a hull landed on a live piece, applyMoveToBoard silently dropped that hull,
// and the ship's image was still drawn over the square (Humvee overlapping the
// Star Destroyer). Exemptions: the ship's own anchor/hulls, the whole ship being
// captured (its anchor or a hull sits on the anchor destination), and a single
// enemy piece on the anchor square (the capture itself).
function footprintClearAt(srcBoard, fromR, fromC, toR, toC, piece){
  const ownId = piece && piece.hullId;
  const destOcc = srcBoard[toR] && srcBoard[toR][toC];
  const victimId = destOcc && destOcc.hullId && destOcc.hullId !== ownId ? destOcc.hullId : null;
  for (const cell of footprintCells(toR, toC, piece)) {
    const occ = srcBoard[cell.r] && srcBoard[cell.r][cell.c];
    if (!occ) continue;
    if (occ.hullId && occ.hullId === ownId) continue;
    if (victimId && occ.hullId === victimId) continue;
    if (cell.r === toR && cell.c === toC && occ.color !== piece.color) continue;
    return false;
  }
  return true;
}
// Same rule for Dev spawn / Dev edit: a fresh footprint may only cover empty
// squares (or the piece's own existing hulls, when re-typing a ship in place).
function footprintClearForPlace(srcBoard, r, c, piece){
  for (const cell of footprintCells(r, c, piece)) {
    if (cell.r === r && cell.c === c) continue;
    const occ = srcBoard[cell.r] && srcBoard[cell.r][cell.c];
    if (!occ) continue;
    if (piece.hullId && occ.hullId === piece.hullId) continue;
    return false;
  }
  return true;
}

// A hero = Star Destroyer, Megatron, or a disguised Megatron. Heroes are NEVER
// destroyed by special-piece attacks (superlaser, Hellfire, artillery) or by
// Megatron crushing on transform-back — only by normal captures, which still
// need their full attacker count.
function isHeroPiece(p){ return !!p && (p.type === "S" || p.type === "M" || p.disguiseBase === "M"); }

// ---------- Hero durability: Star Destroyer needs 4 attackers, Megatron 3 ----------
// "Attackers" = DISTINCT enemy pieces that currently have a legal capture route
// onto any square of the hero's footprint. A disguised Megatron keeps its
// durability via disguiseBase. The count is live, not cumulative hits.
// Cache: getHeroAttackers is called once per capture attempt, so results are
// cached per board object (a new board object = a new position). Any code that
// mutates the board IN PLACE must call invalidateHeroCache().
let heroAttackerCache = { board: null, rights: null, ep: null, map: new Map() };
function invalidateHeroCache(){ heroAttackerCache = { board: null, rights: null, ep: null, map: new Map() }; }
function heroDurability(piece){
  const base = piece && (piece.disguiseBase || piece.type);
  return base === "S" ? 4 : base === "M" ? 3 : 1;
}
// The victim of a capture move — including en passant, where the victim sits
// on a DIFFERENT square (capRow) from the move's destination. The old code
// only looked at move.to, so en passant silently bypassed durability.
function heroVictimOfMove(srcBoard, move){
  const attacker = srcBoard[move.from.r] && srcBoard[move.from.r][move.from.c];
  if (!attacker) return null;
  if (move.isEnPassant) {
    const capRow = move.to.r - TEAM_DIR[attacker.color];
    const p = srcBoard[capRow] && srcBoard[capRow][move.to.c];
    if (!p) return null;
    return resolvePieceAt(srcBoard, capRow, move.to.c);
  }
  const p = srcBoard[move.to.r] && srcBoard[move.to.r][move.to.c];
  if (!p) return null;
  return resolvePieceAt(srcBoard, move.to.r, move.to.c);
}
function getHeroAttackers(srcBoard, ar, ac, hero, rights, epTarget, needed = Infinity){
  if (heroAttackerCache.board !== srcBoard || heroAttackerCache.rights !== rights || heroAttackerCache.ep !== epTarget) {
    heroAttackerCache = { board: srcBoard, rights, ep: epTarget, map: new Map() };
  }
  const key = ar + "," + ac + ":" + hero.color;
  if (heroAttackerCache.map.has(key)) return heroAttackerCache.map.get(key);
  const cells = new Set(footprintCells(ar, ac, hero).map(x => x.r + "," + x.c));
  const attackers = new Set();
  outer:
  for (let r = 0; r < BOARD_H; r++) for (let c = 0; c < BOARD_W; c++) {
    const p = srcBoard[r][c];
    if (!p || p.type === "X" || p.color === hero.color) continue; // hull squares never attack; anchors count once
    const moves = generatePseudoMoves(srcBoard, r, c, rights, epTarget);
    for (const m of moves) {
      if (!m.isCapture) continue;
      // Victim square: en passant captures the pawn on capRow, not move.to.
      const vr = m.isEnPassant ? m.to.r - TEAM_DIR[p.color] : m.to.r;
      const vc = m.to.c;
      if (!cells.has(vr + "," + vc)) continue;
      if (!footprintFitsAt(m.to.r, m.to.c, p)) continue;
      const simulated = applyMoveToBoard(srcBoard, m);
      if (isInCheck(simulated, p.color)) continue; // pinned attackers don't count
      attackers.add(r + ":" + c);
      if (attackers.size >= needed) break outer; // early exit when only the threshold matters
      break; // one piece counts once, even with several capture routes
    }
  }
  heroAttackerCache.map.set(key, attackers.size);
  return attackers.size;
}
function heroCaptureAllowed(srcBoard, move, rights, epTarget){
  const victim = heroVictimOfMove(srcBoard, move);
  if (!victim) return true;
  const attacker = srcBoard[move.from.r] && srcBoard[move.from.r][move.from.c];
  if (!attacker || victim.piece.color === attacker.color) return true;
  const required = heroDurability(victim.piece);
  if (required <= 1) return true;
  return getHeroAttackers(srcBoard, victim.r, victim.c, victim.piece, rights, epTarget, required) >= required;
}
function resolvePieceAt(srcBoard, r, c){
  const p = srcBoard[r][c];
  if (!p) return null;
  if (p.type !== "X" || !p.hullId) return { r, c, piece: p };
  for (let rr = 0; rr < srcBoard.length; rr++) for (let cc = 0; cc < srcBoard[rr].length; cc++) {
    const q = srcBoard[rr][cc];
    if (q && q.hullId === p.hullId && q.type !== "X") return { r: rr, c: cc, piece: q };
  }
  return { r, c, piece: p }; // anchor gone but a hull remains: treat the hull as itself
}

function getNextTeam(current, bd){
  const teams = teamsOnBoard(bd||board);
  if(teams.length<=1) return current;
  const idx = TEAM_ORDER.indexOf(current);
  for(let i=1;i<=TEAM_ORDER.length;i++){ const cand=TEAM_ORDER[(idx+i)%TEAM_ORDER.length]; if(teams.includes(cand)) return cand; }
  return current;
}
function isHull(p){ return p && p.type==="X"; }
function hullOffsets(type){ const f=CUSTOM_PIECES[type]&&CUSTOM_PIECES[type].footprint; return f||[[0,0]]; }

// AI Piece Values & Piece-Square Tables (from White's perspective, row 0 = rank 8)
const PIECE_VALUES = {
  P: 100, N: 320, B: 330, R: 500, Q: 900, K: 20000,
  C: 420, H: 520, S: 1300, V: 360, J: 650, M: 1100, L: 480, X: 0
};

const PST = {
  P: [
    [ 0,  0,  0,  0,  0,  0,  0,  0],
    [50, 50, 50, 50, 50, 50, 50, 50],
    [10, 10, 20, 30, 30, 20, 10, 10],
    [ 5,  5, 10, 25, 25, 10,  5,  5],
    [ 0,  0,  0, 20, 20,  0,  0,  0],
    [ 5, -5,-10,  0,  0,-10, -5,  5],
    [ 5, 10, 10,-20,-20, 10, 10,  5],
    [ 0,  0,  0,  0,  0,  0,  0,  0]
  ],
  N: [
    [-50,-40,-30,-30,-30,-30,-40,-50],
    [-40,-20,  0,  0,  0,  0,-20,-40],
    [-30,  0, 10, 15, 15, 10,  0,-30],
    [-30,  5, 15, 20, 20, 15,  5,-30],
    [-30,  0, 15, 20, 20, 15,  0,-30],
    [-30,  5, 10, 15, 15, 10,  5,-30],
    [-40,-20,  0,  5,  5,  0,-20,-40],
    [-50,-40,-30,-30,-30,-30,-40,-50]
  ],
  B: [
    [-20,-10,-10,-10,-10,-10,-10,-20],
    [-10,  0,  0,  0,  0,  0,  0,-10],
    [-10,  0,  5, 10, 10,  5,  0,-10],
    [-10,  5,  5, 10, 10,  5,  5,-10],
    [-10,  0, 10, 10, 10, 10,  0,-10],
    [-10, 10, 10, 10, 10, 10, 10,-10],
    [-10,  5,  0,  0,  0,  0,  5,-10],
    [-20,-10,-10,-10,-10,-10,-10,-20]
  ],
  R: [
    [  0,  0,  0,  0,  0,  0,  0,  0],
    [  5, 10, 10, 10, 10, 10, 10,  5],
    [ -5,  0,  0,  0,  0,  0,  0, -5],
    [ -5,  0,  0,  0,  0,  0,  0, -5],
    [ -5,  0,  0,  0,  0,  0,  0, -5],
    [ -5,  0,  0,  0,  0,  0,  0, -5],
    [ -5,  0,  0,  0,  0,  0,  0, -5],
    [  0,  0,  0,  5,  5,  0,  0,  0]
  ],
  Q: [
    [-20,-10,-10, -5, -5,-10,-10,-20],
    [-10,  0,  0,  0,  0,  0,  0,-10],
    [-10,  0,  5,  5,  5,  5,  0,-10],
    [ -5,  0,  5,  5,  5,  5,  0, -5],
    [  0,  0,  5,  5,  5,  5,  0, -5],
    [-10,  5,  5,  5,  5,  5,  0,-10],
    [-10,  0,  5,  0,  0,  0,  0,-10],
    [-20,-10,-10, -5, -5,-10,-10,-20]
  ],
  K: [
    [-30,-40,-40,-50,-50,-40,-40,-30],
    [-30,-40,-40,-50,-50,-40,-40,-30],
    [-30,-40,-40,-50,-50,-40,-40,-30],
    [-30,-40,-40,-50,-50,-40,-40,-30],
    [-20,-30,-30,-40,-40,-30,-30,-20],
    [-10,-20,-20,-20,-20,-20,-20,-10],
    [ 20, 20,  0,  0,  0,  0, 20, 20],
    [ 20, 30, 10,  0,  0, 10, 30, 20]
  ]
};

let board = [];
let turn = "w";
let selectedSquare = null;
let legalMovesForSelected = [];
let castlingRights = { wK: true, wQ: true, bK: true, bQ: true };
let enPassantTarget = null;
let halfMoveClock = 0;
let fullMoveNumber = 1;
let positionHistory = {};
let moveLog = [];
let captured = { w: [], b: [] };
let lastMove = null;
let gameOver = false;
let flipped = false;
let pendingPromotion = null;
let aiThinking = false;
let aiTimeoutId = null;
let devMode=false; let devEditing=null; let devSpawning=null;
let specialMode = null; // null | "superlaser" (Star Destroyer aiming)
const DEV_PASSWORD="therook";

// Game settings
let gameMode = "ai"; // "ai" | "pvp" | "online"
let aiDepth = 2;     // 1 = Easy, 2 = Medium, 3 = Hard
let humanColor = "w";

const boardEl = document.getElementById("chessboard");
const piecesLayerEl = document.getElementById("pieces-layer");
let lastSquarePx = 64; // size of one square in px, recomputed every render so squares stay square
const turnIndicatorEl = document.getElementById("turn-indicator");
const statusEl = document.getElementById("game-status");
const deployBtnEl = document.getElementById("deploy-btn");
const superlaserBtnEl = document.getElementById("superlaser-btn");
const hellfireBtnEl = document.getElementById("hellfire-btn");
const artilleryBtnEl = document.getElementById("artillery-btn");
const nukeBtnEl = document.getElementById("nuke-btn");
const megatronPawnBtnEl = document.getElementById("megatron-pawn-btn");
const megatronHorseBtnEl = document.getElementById("megatron-horse-btn");
const megatronReturnBtnEl = document.getElementById("megatron-return-btn");
const capturedByWhiteEl = document.getElementById("captured-by-white");
const capturedByBlackEl = document.getElementById("captured-by-black");
const moveHistoryEl = document.getElementById("move-history");
const promoModalEl = document.getElementById("promotion-modal");
const promoChoicesEl = document.getElementById("promotion-choices");
const devBtn=document.getElementById("dev-mode-btn"); const devBar=document.getElementById("dev-bar");
const devModal=document.getElementById("dev-modal"); const devSpawnModal=document.getElementById("dev-spawn-modal");

const modeSelectEl = document.getElementById("mode-select");
const difficultySelectEl = document.getElementById("difficulty-select");
const playerColorSelectEl = document.getElementById("player-color-select");

function updateControlStates() {
  const isAI = gameMode === "ai";
  difficultySelectEl.disabled = !isAI;
  playerColorSelectEl.disabled = !isAI;
}

function buildStandardBoard(){
  const emptyRow=()=>Array(BOARD_W).fill(null);
  const backRank=(color)=>{
    const rank=[];
    if(BOARD_W===8) return ["R","N","B","Q","K","B","N","R"].map(t=>({color, type:t}));
    const mid=Math.floor(BOARD_W/2);
    for(let c=0;c<BOARD_W;c++){
      let t;
      if(c===mid) t="K"; else if(c===mid-1) t="Q";
      else t=["R","N","B"][c%3];
      rank.push({color, type:t});
    }
    return rank;
  };
  const rows=[];
  for(let r=0;r<BOARD_H;r++) rows.push(emptyRow());
  rows[0]=backRank("b");
  rows[1]=Array.from({length:BOARD_W},()=>({color:"b", type:"P"}));
  rows[BOARD_H-2]=Array.from({length:BOARD_W},()=>({color:"w", type:"P"}));
  rows[BOARD_H-1]=backRank("w");
  return rows;
}
function initGame() {
  if (aiTimeoutId) { clearTimeout(aiTimeoutId); aiTimeoutId = null; }
  aiThinking = false;
  board = buildStandardBoard();
  turn = "w";
  selectedSquare = null;
  legalMovesForSelected = [];
  specialMode = null;
  invalidateHeroCache();
  castlingRights = { wK: true, wQ: true, bK: true, bQ: true };
  enPassantTarget = null;
  halfMoveClock = 0;
  fullMoveNumber = 1;
  positionHistory = {};
  moveLog = [];
  captured = { w: [], b: [] };
  lastMove = null;
  gameOver = false;
  pendingPromotion = null;
  promoModalEl.classList.add("hidden");
  if (gameMode === "ai") { flipped = humanColor === "b"; }
  recordPosition();
  renderAll();
  setStatus("White to move.", false);
  maybeTriggerAI();
  sendOnlineSync(); // online: New Game / board-size change resets the other player's board too
}

function inBounds(r, c) {
  return r >= 0 && r < BOARD_H && c >= 0 && c < BOARD_W;
}

function cloneBoard(srcBoard) {
  return srcBoard.map(row => row.map(cell => (cell ? { ...cell } : null)));
}

function effectiveType(p){ return (p && p.moveAs) ? p.moveAs : (p ? p.type : null); }
// Julius Caesar aura: a friendly pawn directly beside a Caesar moves like a Queen
// until that pawn itself moves (then caesarSpent sticks and it reverts for good).
function effectiveTypeAt(srcBoard, r, c, piece){
  if(!piece) return null;
  if(piece.moveAs) return piece.moveAs;
  if(piece.type==="P" && !piece.caesarSpent && srcBoard){
    for(let dr=-1;dr<=1;dr++) for(let dc=-1;dc<=1;dc++){
      if(!dr && !dc) continue;
      const nr=r+dr, nc=c+dc;
      if(nr>=0 && nr<srcBoard.length && nc>=0 && nc<(srcBoard[0]||[]).length){
        const n=srcBoard[nr][nc];
        if(n && n.type==="J" && n.color===piece.color) return "Q";
      }
    }
  }
  return piece.type;
}
function coordToAlgebraic(r, c) {
  return FILES[c] + (BOARD_H - r);
}

function findKing(srcBoard, color) {
  for (let r = 0; r < BOARD_H; r++) {
    for (let c = 0; c < BOARD_W; c++) {
      const p = srcBoard[r][c];
      if (p && p.color === color && p.type === "K") {
        return { r, c };
      }
    }
  }
  return null;
}

function isInCheck(srcBoard, color) {
  const kingPos = findKing(srcBoard, color);
  if (!kingPos) return false;
  const enemy = color === "w" ? "b" : "w";
  // In multi-team games, ANY other team attacking the king counts as check.
  // isSquareAttacked is per-attacker-colour, so check every other team present.
  for (const team of teamsOnBoard(srcBoard)) {
    if (team === color) continue;
    if (isSquareAttacked(srcBoard, kingPos.r, kingPos.c, team)) return true;
  }
  return false;
}

function isSquareAttackedByAny(srcBoard, r, c, color){
  for (const team of teamsOnBoard(srcBoard)) if (team !== color && isSquareAttacked(srcBoard, r, c, team)) return true;
  return false;
}
function isSquareAttacked(srcBoard, targetR, targetC, byColor) {
  const pawnDir = -TEAM_DIR[byColor];
  for (const dc of [-1, 1]) {
    const pr = targetR + pawnDir;
    const pc = targetC + dc;
    if (inBounds(pr, pc)) {
      const p = srcBoard[pr][pc];
      if (p && p.color === byColor && effectiveTypeAt(srcBoard, pr, pc, p) === "P") return true;
    }
  }
  const knightOffsets = [[-2,-1],[-2,1],[-1,-2],[-1,2],[1,-2],[1,2],[2,-1],[2,1]];
  for (const [dr, dc] of knightOffsets) {
    const nr = targetR + dr, nc = targetC + dc;
    if (inBounds(nr, nc)) {
      const p = srcBoard[nr][nc];
      if (p && p.color === byColor && effectiveTypeAt(srcBoard, nr, nc, p) === "N") return true;
    }
  }
  // Heroes: Cannon fires straight (needs a screen), Helicopter strikes from up to 4 away, Star Destroyer bombards straight up to 2, Megatron leaps like a Knight (handled above) and steps like a King (below)
  for (let dr=-1; dr<=1; dr++) for (let dc=-1; dc<=1; dc++) {
    if (!dr && !dc) continue;
    const kr = targetR + dr, kc = targetC + dc;
    if (inBounds(kr, kc)) {
      const p = srcBoard[kr][kc];
      if (p && p.color === byColor && ["K","J","V","S","L"].includes(effectiveTypeAt(srcBoard, kr, kc, p))) return true;
    }
  }
  for (let dr=-1; dr<=1; dr++) for (let dc=-1; dc<=1; dc++) {
    if (!dr && !dc) continue;
    // Helicopter: up to 4 squares in any direction, flies over everything
    for (let d=1; d<=4; d++) {
      const hr = targetR + dr*d, hc = targetC + dc*d;
      if (!inBounds(hr, hc)) break;
      const p = srcBoard[hr][hc];
      if (p && p.color === byColor && effectiveTypeAt(srcBoard, hr, hc, p) === "H") return true;
    }
    // Star Destroyer bombardment: straight lines, up to 2 away
    if (dr===0 || dc===0) {
      for (let d=1; d<=2; d++) {
        const sr = targetR + dr*d, sc = targetC + dc*d;
        if (!inBounds(sr, sc)) break;
        const p = srcBoard[sr][sc];
        if (p && p.color === byColor && effectiveTypeAt(srcBoard, sr, sc, p) === "S") return true;
      }
    }
  }
  const straightDirs = [[-1,0],[1,0],[0,-1],[0,1]];
  for (const [dr, dc] of straightDirs) {
    let r = targetR + dr, c = targetC + dc, screens = 0;
    while (inBounds(r, c)) {
      const p = srcBoard[r][c];
      if (p) {
        if (screens===0 && p.color === byColor && (effectiveTypeAt(srcBoard, r, c, p) === "R" || effectiveTypeAt(srcBoard, r, c, p) === "Q")) return true;
        if (p.color === byColor && effectiveTypeAt(srcBoard, r, c, p) === "C") {
          // Cannon: needs exactly one screen between it and the target
          let rr = r + dr, cc = c + dc, mid = null;
          while (inBounds(rr, cc)) { if (srcBoard[rr][cc]) { mid = srcBoard[rr][cc]; break; } rr += dr; cc += dc; }
          // the first piece beyond the cannon is the screen; the target must be the next piece
          if (mid) { let rr2 = rr + dr, cc2 = cc + dc; while (inBounds(rr2, cc2)) { if (srcBoard[rr2][cc2]) { if (rr2===targetR && cc2===targetC) return true; break; } rr2 += dr; cc2 += dc; } }
        }
        break;
      }
      r += dr; c += dc;
    }
  }
  const diagDirs = [[-1,-1],[-1,1],[1,-1],[1,1]];
  for (const [dr, dc] of diagDirs) {
    let r = targetR + dr, c = targetC + dc;
    while (inBounds(r, c)) {
      const p = srcBoard[r][c];
      if (p) {
        if (p.color === byColor && (effectiveTypeAt(srcBoard, r, c, p) === "B" || effectiveTypeAt(srcBoard, r, c, p) === "Q")) return true;
        break;
      }
      r += dr; c += dc;
    }
  }
  return false;
}

function generatePseudoMoves(srcBoard, r, c, rights, epTarget, allowCastle=true) {
  const piece = srcBoard[r][c];
  if (!piece) return [];
  if (piece.type === "X") return []; // hulls never move on their own; the anchor moves them
  const effType = effectiveTypeAt(srcBoard, r, c, piece);
  const moves = [];
  const color = piece.color;
  const ownHull = (t) => t && t.type === "X" && t.hullId && t.hullId === piece.hullId;
  const stepOk = (t) => !t || ownHull(t) || t.color !== color; // can land here?
  const isCap = (t) => !!t && !ownHull(t) && t.color !== color;

  if (effType === "P") {
    const dir = TEAM_DIR[color];
    const startRow = dir === -1 ? BOARD_H - 2 : 1;
    const promoRow = dir === -1 ? 0 : BOARD_H - 1;
    const oneR = r + dir;
    if (inBounds(oneR, c) && !srcBoard[oneR][c]) {
      moves.push({ from: { r, c }, to: { r: oneR, c }, isPromotion: oneR === promoRow });
      const twoR = r + dir * 2;
      if (r === startRow && !srcBoard[twoR][c]) {
        moves.push({ from: { r, c }, to: { r: twoR, c }, isDoublePawn: true });
      }
    }
    for (const dc of [-1, 1]) {
      const capC = c + dc;
      if (!inBounds(oneR, capC)) continue;
      const target = srcBoard[oneR][capC];
      if (target && target.color !== color) {
        moves.push({ from: { r, c }, to: { r: oneR, c: capC }, isCapture: true, isPromotion: oneR === promoRow });
      } else if (epTarget && epTarget.r === oneR && epTarget.c === capC) {
        moves.push({ from: { r, c }, to: { r: oneR, c: capC }, isCapture: true, isEnPassant: true });
      }
    }
  } else if (effType === "N") {
    const offsets = [[-2,-1],[-2,1],[-1,-2],[-1,2],[1,-2],[1,2],[2,-1],[2,1]];
    for (const [dr, dc] of offsets) {
      const nr = r + dr, nc = c + dc;
      if (!inBounds(nr, nc)) continue;
      const target = srcBoard[nr][nc];
      if (stepOk(target)) moves.push({ from: { r, c }, to: { r: nr, c: nc }, isCapture: isCap(target) });
    }
  } else if (effType === "B" || effType === "R" || effType === "Q") {
    const dirs = [];
    if (effType === "R" || effType === "Q") dirs.push([-1,0],[1,0],[0,-1],[0,1]);
    if (effType === "B" || effType === "Q") dirs.push([-1,-1],[-1,1],[1,-1],[1,1]);
    for (const [dr, dc] of dirs) {
      let nr = r + dr, nc = c + dc;
      while (inBounds(nr, nc)) {
        const target = srcBoard[nr][nc];
        if (!target) { moves.push({ from: { r, c }, to: { r: nr, c: nc }, isCapture: false }); }
        else if (ownHull(target)) { moves.push({ from: { r, c }, to: { r: nr, c: nc }, isCapture: false }); }
        else { if (target.color !== color) moves.push({ from: { r, c }, to: { r: nr, c: nc }, isCapture: true }); break; }
        nr += dr; nc += dc;
      }
    }
  } else if (effType === "C") {
    // CANNON: lumbers 1 square like a King. Its punch is the long-range
    // artillery shot (button), not its normal capture.
    for (let dr=-1; dr<=1; dr++) for (let dc=-1; dc<=1; dc++) {
      if (!dr && !dc) continue;
      const nr = r + dr, nc = c + dc;
      if (!inBounds(nr, nc)) continue;
      const target = srcBoard[nr][nc];
      if (stepOk(target)) moves.push({ from: { r, c }, to: { r: nr, c: nc }, isCapture: isCap(target) });
    }
  } else if (effType === "H") {
    // HELICOPTER: flies like a Queen up to 4 squares, straight over any pieces.
    for (let dr=-1; dr<=1; dr++) for (let dc=-1; dc<=1; dc++) {
      if (!dr && !dc) continue;
      for (let d=1; d<=4; d++) {
        const nr = r + dr*d, nc = c + dc*d;
        if (!inBounds(nr, nc)) break;
        const target = srcBoard[nr][nc];
        if (!target || ownHull(target)) { moves.push({ from: { r, c }, to: { r: nr, c: nc }, isCapture: false }); }
        else if (target.color !== color) { moves.push({ from: { r, c }, to: { r: nr, c: nc }, isCapture: true }); break; }
        else { /* friendly piece: helicopter flies straight over it */ }
      }
    }
  } else if (effType === "S") {
    // STAR DESTROYER (3x2): lumbers 1 square like a King, and BOMBARDs straight up to 2 squares (capture only, jumps over pieces).
    for (let dr=-1; dr<=1; dr++) for (let dc=-1; dc<=1; dc++) {
      if (!dr && !dc) continue;
      const nr = r + dr, nc = c + dc;
      if (!inBounds(nr, nc)) continue;
      const target = srcBoard[nr][nc];
      if (stepOk(target)) moves.push({ from: { r, c }, to: { r: nr, c: nc }, isCapture: isCap(target) });
    }
    for (const [dr, dc] of [[-1,0],[1,0],[0,-1],[0,1]]) {
      for (let d=1; d<=2; d++) {
        const nr = r + dr*d, nc = c + dc*d;
        if (!inBounds(nr, nc)) break;
        const target = srcBoard[nr][nc];
        if (target && target.color !== color) { moves.push({ from: { r, c }, to: { r: nr, c: nc }, isCapture: true, isBombard: true }); }
      }
    }
  } else if (effType === "V") {
    // HUMVEE: fast scout — slides like a Rook but only 2 squares. On moving, it drops 3 friendly Pawns around itself.
    for (const [dr, dc] of [[-1,0],[1,0],[0,-1],[0,1]]) {
      for (let d=1; d<=2; d++) {
        const nr = r + dr*d, nc = c + dc*d;
        if (!inBounds(nr, nc)) break;
        const target = srcBoard[nr][nc];
        if (!target || ownHull(target)) { moves.push({ from: { r, c }, to: { r: nr, c: nc }, isCapture: false }); }
        else { if (target.color !== color) moves.push({ from: { r, c }, to: { r: nr, c: nc }, isCapture: true }); break; }
      }
    }
  } else if (effType === "J") {
    // JULIUS CAESAR: steps 1 square like a King. Any friendly Pawn directly beside him moves like a Queen (until that Pawn moves).
    for (let dr=-1; dr<=1; dr++) for (let dc=-1; dc<=1; dc++) {
      if (!dr && !dc) continue;
      const nr = r + dr, nc = c + dc;
      if (!inBounds(nr, nc)) continue;
      const target = srcBoard[nr][nc];
      if (stepOk(target)) moves.push({ from: { r, c }, to: { r: nr, c: nc }, isCapture: isCap(target) });
    }
  } else if (effType === "L") {
    // THE DICTATOR: slow-moving — steps 1 square like a King. Its real
    // power is the nuclear strike (button): a 3x3 blast anywhere on the board.
    for (let dr=-1; dr<=1; dr++) for (let dc=-1; dc<=1; dc++) {
      if (!dr && !dc) continue;
      const nr = r + dr, nc = c + dc;
      if (!inBounds(nr, nc)) continue;
      const target = srcBoard[nr][nc];
      if (stepOk(target)) moves.push({ from: { r, c }, to: { r: nr, c: nc }, isCapture: isCap(target) });
    }
  } else if (effType === "M") {
    // MEGATRON (2x2): leaps like a Knight, and crushes anything 1 square away.
    for (const [dr, dc] of [[-2,-1],[-2,1],[-1,-2],[-1,2],[1,-2],[1,2],[2,-1],[2,1],[-1,-1],[-1,0],[-1,1],[0,-1],[0,1],[1,-1],[1,0],[1,1]]) {
      const nr = r + dr, nc = c + dc;
      if (!inBounds(nr, nc)) continue;
      const target = srcBoard[nr][nc];
      if (stepOk(target)) moves.push({ from: { r, c }, to: { r: nr, c: nc }, isCapture: isCap(target) });
    }
  } else if (effType === "K") {
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        if (dr === 0 && dc === 0) continue;
        const nr = r + dr, nc = c + dc;
        if (!inBounds(nr, nc)) continue;
        const target = srcBoard[nr][nc];
        if (stepOk(target)) moves.push({ from: { r, c }, to: { r: nr, c: nc }, isCapture: isCap(target) });
      }
    }
    const homeRow = color === "w" ? BOARD_H - 1 : 0;
    if (BOARD_W === 8 && piece.type === "K" && allowCastle && r === homeRow && c === 4 && !isInCheck(srcBoard, color)) {
      const kSide = color === "w" ? rights.wK : rights.bK;
      if (kSide && !srcBoard[homeRow][5] && !srcBoard[homeRow][6] && srcBoard[homeRow][7] && srcBoard[homeRow][7].type === "R" && srcBoard[homeRow][7].color === color && !isSquareAttackedByAny(srcBoard, homeRow, 5, color) && !isSquareAttackedByAny(srcBoard, homeRow, 6, color)) {
        moves.push({ from: { r, c }, to: { r: homeRow, c: 6 }, isCastle: "K" });
      }
      const qSide = color === "w" ? rights.wQ : rights.bQ;
      if (qSide && !srcBoard[homeRow][3] && !srcBoard[homeRow][2] && !srcBoard[homeRow][1] && srcBoard[homeRow][0] && srcBoard[homeRow][0].type === "R" && srcBoard[homeRow][0].color === color && !isSquareAttackedByAny(srcBoard, homeRow, 3, color) && !isSquareAttackedByAny(srcBoard, homeRow, 2, color)) {
        moves.push({ from: { r, c }, to: { r: homeRow, c: 2 }, isCastle: "Q" });
      }
    }
  }
  return moves;
}


function applyMoveToBoard(srcBoard, move, promotionType = "Q") {
  const next = cloneBoard(srcBoard);
  const movingPiece = { ...next[move.from.r][move.from.c] };
  // A pawn that was empowered by Caesar reverts after it moves
  const wasEmpowered = movingPiece.type === "P" && !movingPiece.moveAs && effectiveTypeAt(srcBoard, move.from.r, move.from.c, movingPiece) === "Q";
  next[move.from.r][move.from.c] = null;
  if (move.isEnPassant) {
    const capRow = move.to.r - TEAM_DIR[movingPiece.color];
    next[capRow][move.to.c] = null;
  }
  // Capture: if the target is a hull or an anchor of a DIFFERENT multi-square ship, the whole ship is destroyed.
  // (Moving onto your OWN hull square is just the ship overlapping itself as it shifts — must NOT delete its hulls.)
  const destPiece = next[move.to.r][move.to.c];
  if (destPiece && destPiece.hullId && destPiece.hullId !== movingPiece.hullId) {
    for (let rr=0; rr<next.length; rr++) for (let cc=0; cc<next[rr].length; cc++) {
      if (next[rr][cc] && next[rr][cc].hullId === destPiece.hullId) next[rr][cc] = null;
    }
  }
  if (move.isCastle === "K") {
    const row = move.from.r;
    next[row][5] = next[row][7]; next[row][7] = null;
  } else if (move.isCastle === "Q") {
    const row = move.from.r;
    next[row][3] = next[row][0]; next[row][0] = null;
  }
  // Multi-square ships: move their hulls by the same delta
  if (movingPiece.hullId) {
    const dr = move.to.r - move.from.r, dc = move.to.c - move.from.c;
    const hulls = [];
    for (let rr=0; rr<next.length; rr++) for (let cc=0; cc<next[rr].length; cc++) {
      const q = next[rr][cc];
      if (q && q.hullId === movingPiece.hullId && q.type === "X") { hulls.push({p:{...q}, r:rr, c:cc}); next[rr][cc] = null; }
    }
    for (const h of hulls) {
      const nr = h.r + dr, nc = h.c + dc;
      if (inBounds(nr, nc) && !next[nr][nc]) next[nr][nc] = h.p;
    }
  }
  if (move.isPromotion) {
    movingPiece.type = promotionType;
    delete movingPiece.moveAs;
    delete movingPiece.disguiseBase; // PATCH: a promoted disguised pawn is just a queen/etc. — it stops being Megatron
  }
  if (wasEmpowered) movingPiece.caesarSpent = true;
  next[move.to.r][move.to.c] = movingPiece;
  return next;
}


function computeNextRights(srcBoard, move, rights) {
  const nextRights = { ...rights };
  const movingPiece = srcBoard[move.from.r][move.from.c];
  const capturedPiece = srcBoard[move.to.r][move.to.c];

  if (movingPiece && movingPiece.type === "K") {
    if (movingPiece.color === "w") {
      nextRights.wK = false;
      nextRights.wQ = false;
    } else {
      nextRights.bK = false;
      nextRights.bQ = false;
    }
  }
  if (movingPiece && movingPiece.type === "R") {
    if (move.from.r === BOARD_H - 1 && move.from.c === 0) nextRights.wQ = false;
    if (move.from.r === BOARD_H - 1 && move.from.c === BOARD_W - 1) nextRights.wK = false;
    if (move.from.r === 0 && move.from.c === 0) nextRights.bQ = false;
    if (move.from.r === 0 && move.from.c === BOARD_W - 1) nextRights.bK = false;
  }
  if (capturedPiece && capturedPiece.type === "R") {
    if (move.to.r === BOARD_H - 1 && move.to.c === 0) nextRights.wQ = false;
    if (move.to.r === BOARD_H - 1 && move.to.c === BOARD_W - 1) nextRights.wK = false;
    if (move.to.r === 0 && move.to.c === 0) nextRights.bQ = false;
    if (move.to.r === 0 && move.to.c === BOARD_W - 1) nextRights.bK = false;
  }
  return nextRights;
}

function computeNextEP(move) {
  if (move.isDoublePawn) {
    return { r: (move.from.r + move.to.r) / 2, c: move.from.c };
  }
  return null;
}

function getLegalMovesForSquare(r, c) {
  // r,c may be any covered square of a multi-square piece — resolve to the anchor.
  const resolved = resolvePieceAt(board, r, c);
  if (!resolved || resolved.piece.color !== turn) return [];
  const ar = resolved.r, ac = resolved.c, piece = resolved.piece;
  const pseudo = generatePseudoMoves(board, ar, ac, castlingRights, enPassantTarget);
  const legal = pseudo.filter(move => {
    if (!footprintFitsAt(move.to.r, move.to.c, piece)) return false;
    if (!footprintClearAt(board, ar, ac, move.to.r, move.to.c, piece)) return false;
    if (move.isCapture && !heroCaptureAllowed(board, move, castlingRights, enPassantTarget)) return false;
    const simulated = applyMoveToBoard(board, move);
    return !isInCheck(simulated, turn);
  });
  // EXPANDED SELECTION: a giant piece doesn't move to a single square, it moves
  // its whole footprint. So every square the footprint WOULD cover after a move
  // is also a clickable target for that move (marked with anchorTo = the real
  // anchor destination). The board highlights the whole destination footprint.
  // One clicked square can be a footprint cell of SEVERAL different moves
  // (e.g. the enemy ship's anchor square is also inside the footprint of a
  // plain king-step). If we kept the first one, clicking the enemy ship
  // could move your ship somewhere silly instead of capturing it.
  // So when moves compete for the same square, the best one wins:
  //   landing the ANCHOR exactly there  >  just covering it with the hull,
  //   and a CAPTURE beats a quiet move.
  const byCell = new Map();
  const scoreOf = (m, isAnchorCell) => (isAnchorCell ? 2 : 0) + (m.isCapture ? 1 : 0);
  for (const move of legal) {
    for (const cell of footprintCells(move.to.r, move.to.c, piece)) {
      const key = cell.r + "," + cell.c;
      const isAnchorCell = cell.r === move.to.r && cell.c === move.to.c;
      const candidate = {
        ...move,
        to: { r: cell.r, c: cell.c },
        anchorTo: { r: move.to.r, c: move.to.c },
        isFootprintTarget: !isAnchorCell
      };
      const existing = byCell.get(key);
      if (!existing || scoreOf(candidate, isAnchorCell) > scoreOf(existing.move, existing.isAnchorCell)) {
        byCell.set(key, { move: candidate, isAnchorCell });
      }
    }
  }
  return [...byCell.values()].map(e => e.move);
}

function getAllLegalMovesForState(srcBoard, color, rights, epTarget) {
  const all = [];
  for (let r = 0; r < BOARD_H; r++) {
    for (let c = 0; c < BOARD_W; c++) {
      const p = srcBoard[r][c];
      if (p && p.color === color) {
        const pseudo = generatePseudoMoves(srcBoard, r, c, rights, epTarget);
        for (const move of pseudo) {
          if (!footprintFitsAt(move.to.r, move.to.c, p)) continue;
          if (!footprintClearAt(srcBoard, r, c, move.to.r, move.to.c, p)) continue;
          if (move.isCapture && !heroCaptureAllowed(srcBoard, move, rights, epTarget)) continue;
          const simulated = applyMoveToBoard(srcBoard, move);
          if (!isInCheck(simulated, color)) {
            all.push(move);
          }
        }
      }
    }
  }
  return all;
}

function getAllLegalMoves(color) {
  return getAllLegalMovesForState(board, color, castlingRights, enPassantTarget);
}

// ==========================================
// AI ENGINE (Minimax + Alpha-Beta Pruning)
// ==========================================

function evaluateBoard(srcBoard) {
  let score = 0;
  for (let r = 0; r < BOARD_H; r++) {
    for (let c = 0; c < BOARD_W; c++) {
      const p = srcBoard[r][c];
      if (!p) continue;
      const baseVal = PIECE_VALUES[p.type] || 0;
      const pstRow = p.color === "w" ? r : BOARD_H - 1 - r;
      const posVal = (PST[p.type] && PST[p.type][pstRow] && PST[p.type][pstRow][c]) || 0;
      const total = baseVal + posVal;
      score += p.color === "w" ? total : -total;
    }
  }
  return score;
}

function orderMoves(srcBoard, moves) {
  return moves.sort((a, b) => {
    let scoreA = 0;
    let scoreB = 0;
    if (a.isCapture) {
      const victimA = srcBoard[a.to.r][a.to.c];
      const attackerA = srcBoard[a.from.r][a.from.c];
      scoreA += 10 * (victimA ? (PIECE_VALUES[victimA.type]||0) : 100) - (PIECE_VALUES[attackerA.type]||0);
    }
    if (b.isCapture) {
      const victimB = srcBoard[b.to.r][b.to.c];
      const attackerB = srcBoard[b.from.r][b.from.c];
      scoreB += 10 * (victimB ? (PIECE_VALUES[victimB.type]||0) : 100) - (PIECE_VALUES[attackerB.type]||0);
    }
    if (a.isPromotion) scoreA += 800;
    if (b.isPromotion) scoreB += 800;
    return scoreB - scoreA;
  });
}

function minimax(srcBoard, depth, alpha, beta, maximizingColor, rights, epTarget) {
  const moves = getAllLegalMovesForState(srcBoard, maximizingColor, rights, epTarget);

  if (moves.length === 0) {
    if (isInCheck(srcBoard, maximizingColor)) {
      return maximizingColor === "w" ? -99999 - depth : 99999 + depth;
    }
    return 0; // Stalemate
  }

  if (depth === 0) {
    return evaluateBoard(srcBoard);
  }

  orderMoves(srcBoard, moves);
  const nextColor = maximizingColor === "w" ? "b" : "w";

  if (maximizingColor === "w") {
    let maxEval = -Infinity;
    for (const move of moves) {
      const nextB = applyMoveToBoard(srcBoard, move, "Q");
      const nextR = computeNextRights(srcBoard, move, rights);
      const nextEP = computeNextEP(move);
      const evalScore = minimax(nextB, depth - 1, alpha, beta, nextColor, nextR, nextEP);
      if (evalScore > maxEval) maxEval = evalScore;
      if (evalScore > alpha) alpha = evalScore;
      if (beta <= alpha) break;
    }
    return maxEval;
  } else {
    let minEval = Infinity;
    for (const move of moves) {
      const nextB = applyMoveToBoard(srcBoard, move, "Q");
      const nextR = computeNextRights(srcBoard, move, rights);
      const nextEP = computeNextEP(move);
      const evalScore = minimax(nextB, depth - 1, alpha, beta, nextColor, nextR, nextEP);
      if (evalScore < minEval) minEval = evalScore;
      if (evalScore < beta) beta = evalScore;
      if (beta <= alpha) break;
    }
    return minEval;
  }
}

function chooseBestAIMove(aiColor, depth) {
  const moves = getAllLegalMoves(aiColor);
  if (moves.length === 0) return null;

  orderMoves(board, moves);
  const isMaximizing = aiColor === "w";
  let bestScore = isMaximizing ? -Infinity : Infinity;
  let bestMoves = [];
  const nextColor = aiColor === "w" ? "b" : "w";

  for (const move of moves) {
    const nextB = applyMoveToBoard(board, move, "Q");
    const nextR = computeNextRights(board, move, castlingRights);
    const nextEP = computeNextEP(move);
    let score = minimax(nextB, depth - 1, -Infinity, Infinity, nextColor, nextR, nextEP);

    // Slight randomness on Easy mode so it feels natural and varied
    if (depth === 1) {
      score += (Math.random() - 0.5) * 60;
    }

    if (isMaximizing) {
      if (score > bestScore) {
        bestScore = score;
        bestMoves = [move];
      } else if (score === bestScore) {
        bestMoves.push(move);
      }
    } else {
      if (score < bestScore) {
        bestScore = score;
        bestMoves = [move];
      } else if (score === bestScore) {
        bestMoves.push(move);
      }
    }
  }

  return bestMoves[Math.floor(Math.random() * bestMoves.length)];
}

function maybeTriggerAI() {
  if (gameOver || gameMode !== "ai") return;
  const aiColor = turn; // in AI mode every non-human team is AI-controlled (Black, and Red/Green/Blue if present)
  if (turn === humanColor) return;

  aiThinking = true;
  setStatus("AI is thinking...", false);

  aiTimeoutId = setTimeout(() => {
    aiTimeoutId = null;
    if (gameOver || gameMode !== "ai" || turn !== aiColor) {
      aiThinking = false;
      return;
    }
    // The AI uses the same special actions a human can: laser, transform-back, disguise.
    const special = chooseBestAISpecial(aiColor);
    aiThinking = false;
    if (special && executeAISpecial(aiColor, special)) return;
    const chosenMove = (aiColor === "w" || aiColor === "b")
      ? chooseBestAIMove(aiColor, aiDepth)
      : (() => { const ms = getAllLegalMoves(aiColor); return ms.length ? ms[Math.floor(Math.random() * ms.length)] : null; })();
    if (chosenMove) {
      finalizeMove(chosenMove, "Q");
    }
  }, 180);
}

// ==========================================
// GAME STATE, NOTATION & UI
// ==========================================

function getPositionKey() {
  const rows = board
    .map(row => row.map(p => (p ? p.color + p.type : "..")).join(""))
    .join("/");
  const rights = `${castlingRights.wK ? "K" : ""}${castlingRights.wQ ? "Q" : ""}${castlingRights.bK ? "k" : ""}${castlingRights.bQ ? "q" : ""}` || "-";
  const ep = enPassantTarget ? coordToAlgebraic(enPassantTarget.r, enPassantTarget.c) : "-";
  return `${rows} ${turn} ${rights} ${ep}`;
}

function recordPosition() {
  const key = getPositionKey();
  positionHistory[key] = (positionHistory[key] || 0) + 1;
}

function hasInsufficientMaterial() {
  if (teamsOnBoard(board).length > 2) return false; // multi-team draws are handled by elimination, not this rule
  const pieces = [];
  for (let r = 0; r < BOARD_H; r++) {
    for (let c = 0; c < BOARD_W; c++) {
      if (board[r][c]) {
        pieces.push({ ...board[r][c], r, c });
      }
    }
  }

  if (pieces.length === 2) return true;
  if (pieces.length === 3) {
    return pieces.some(p => p.type === "B" || p.type === "N");
  }
  if (pieces.length === 4) {
    const bishops = pieces.filter(p => p.type === "B");
    if (bishops.length === 2 && bishops[0].color !== bishops[1].color) {
      const sqColor1 = (bishops[0].r + bishops[0].c) % 2;
      const sqColor2 = (bishops[1].r + bishops[1].c) % 2;
      if (sqColor1 === sqColor2) return true;
    }
  }
  return false;
}

function formatAlgebraicNotation(move, piece, capturedPiece, promotionType, givesCheck, givesMate) {
  if (move.isCastle === "K") {
    return "O-O" + (givesMate ? "#" : givesCheck ? "+" : "");
  }
  if (move.isCastle === "Q") {
    return "O-O-O" + (givesMate ? "#" : givesCheck ? "+" : "");
  }

  let notation = "";
  const dest = coordToAlgebraic(move.to.r, move.to.c);

  if (piece.type === "P") {
    if (move.isCapture) {
      notation += FILES[move.from.c] + "x";
    }
    notation += dest;
    if (move.isPromotion) {
      notation += "=" + promotionType;
    }
  } else {
    notation += piece.type;
    const sameTypeMoves = getAllLegalMoves(piece.color).filter(m => {
      const p = board[m.from.r][m.from.c];
      return (
        p &&
        p.type === piece.type &&
        (m.from.r !== move.from.r || m.from.c !== move.from.c) &&
        m.to.r === move.to.r &&
        m.to.c === move.to.c
      );
    });

    if (sameTypeMoves.length > 0) {
      const sameFile = sameTypeMoves.some(m => m.from.c === move.from.c);
      const sameRank = sameTypeMoves.some(m => m.from.r === move.from.r);
      if (!sameFile) {
        notation += FILES[move.from.c];
      } else if (!sameRank) {
        notation += BOARD_H - move.from.r;
      } else {
        notation += coordToAlgebraic(move.from.r, move.from.c);
      }
    }

    if (capturedPiece || move.isCapture) {
      notation += "x";
    }
    notation += dest;
  }

  if (givesMate) notation += "#";
  else if (givesCheck) notation += "+";

  return notation;
}

function finalizeMove(move, promotionType = "Q") {
  const movingPiece = board[move.from.r][move.from.c];
  let capturedPiece = board[move.to.r][move.to.c];

  if (move.isEnPassant) {
    const capRow = move.to.r - TEAM_DIR[movingPiece.color];
    capturedPiece = board[capRow][move.to.c];
  }
  // Capturing a hull square captures the whole ship — record the anchor, not the hull.
  if (capturedPiece && capturedPiece.type === "X") {
    const resolvedCapture = resolvePieceAt(board, move.to.r, move.to.c);
    if (resolvedCapture) capturedPiece = resolvedCapture.piece;
  }

  const nextBoard = applyMoveToBoard(board, move, promotionType);
  const opponent = getNextTeam(turn, nextBoard);

  const prevBoard = board;
  const prevRights = { ...castlingRights };
  const prevEP = enPassantTarget;

  const finalRights = computeNextRights(board, move, castlingRights);
  const finalEP = computeNextEP(move);

  board = nextBoard;
  castlingRights = finalRights;
  enPassantTarget = finalEP;

  const opponentInCheck = isInCheck(board, opponent);
  const opponentLegalMoves = getAllLegalMoves(opponent);
  const opponentCheckmated = opponentInCheck && opponentLegalMoves.length === 0;

  // Restore temporarily for clean algebraic notation disambiguation
  board = prevBoard;
  castlingRights = prevRights;
  enPassantTarget = prevEP;

  const san = formatAlgebraicNotation(
    move,
    movingPiece,
    capturedPiece,
    promotionType,
    opponentInCheck,
    opponentCheckmated
  );

  // Commit final state
  board = nextBoard;
  castlingRights = finalRights;
  enPassantTarget = finalEP;

  if (capturedPiece) {
    if (!captured[movingPiece.color]) captured[movingPiece.color] = [];
    captured[movingPiece.color].push(capturedPiece);
  }

  if (movingPiece.type === "P" || capturedPiece) {
    halfMoveClock = 0;
  } else {
    halfMoveClock++;
  }

  if (turn === "w") {
    moveLog.push({ moveNumber: fullMoveNumber, white: san });
  } else {
    if (!moveLog.length) moveLog.push({ moveNumber: fullMoveNumber });
    moveLog[moveLog.length - 1][turn] = san;
    if (getNextTeam(turn, nextBoard) === "w") fullMoveNumber++;
  }
  // HUMVEE deploy cooldown: ticks down once per turn of the Humvee's own team.
  // (Deploying itself is a deliberate action — see deployHumveePawns — it no
  // longer happens automatically when the Humvee moves.)
  // Cooldowns tick exactly once per own-team turn, for normal moves and specials alike.
  for (const row of board) for (const q of row) {
    if (q && q.color === movingPiece.color) {
      if (q.deployCd > 0) q.deployCd--;
      if (q.superlaserCd > 0) q.superlaserCd--;
      if (q.hellfireCd > 0) q.hellfireCd--;
      if (q.artilleryCd > 0) q.artilleryCd--;
      if (q.nukeCd > 0) q.nukeCd--;
    }
  }

  lastMove = { from: move.from, to: move.to, fromFootprint: footprintCells(move.from.r, move.from.c, movingPiece) };
  selectedSquare = null;
  legalMovesForSelected = [];
  specialMode = null;
  turn = opponent;

  recordPosition();
  evaluateGameState(opponentInCheck, opponentLegalMoves.length === 0);
  renderAll();
  maybeTriggerAI();
  sendOnlineSync(); // online: send the new board to the other player
}

function evaluateGameState(inCheck, noLegalMoves) {
  const currentName = TEAM_NAME[turn] || turn;
  const currentKey = getPositionKey();
  const teams = teamsOnBoard(board);

  if (noLegalMoves) {
    if (teams.length > 2) {
      if (inCheck) {
        // Checkmated team is ELIMINATED in multi-team games; the last team standing wins
        const dead = turn;
        board = board.map(row => row.map(p => (p && p.color === dead ? null : p)));
        const remaining = teamsOnBoard(board);
        if (remaining.length <= 1) {
          gameOver = true;
          setStatus(`Checkmate! ${TEAM_NAME[remaining[0]] || remaining[0]} wins — ${TEAM_NAME[dead]} was eliminated.`, true);
          return;
        }
        turn = getNextTeam(dead, board);
        setStatus(`${TEAM_NAME[dead]} was checkmated and eliminated! ${TEAM_NAME[turn]} to move.`, true);
        renderAll();
        evaluateGameState(isInCheck(board, turn), getAllLegalMoves(turn).length === 0);
        return;
      } else {
        // Stalemated team just passes in multi-team games
        const passed = turn;
        turn = getNextTeam(passed, board);
        if (turn === passed) { gameOver = true; setStatus("Draw — every remaining team is stalemated.", false); return; }
        setStatus(`${TEAM_NAME[passed]} is stalemated and passes. ${TEAM_NAME[turn]} to move.`, false);
        renderAll();
        evaluateGameState(isInCheck(board, turn), getAllLegalMoves(turn).length === 0);
        return;
      }
    }
    gameOver = true;
    if (inCheck) {
      const winnerName = TEAM_NAME[getNextTeam(turn, board)] || "Other";
      setStatus(`Checkmate! ${winnerName} wins.`, true);
    } else {
      setStatus("Draw by stalemate.", false);
    }
    return;
  }

  if (hasInsufficientMaterial()) { gameOver = true; setStatus("Draw by insufficient material.", false); return; }
  if (halfMoveClock >= 100) { gameOver = true; setStatus("Draw by 50-move rule.", false); return; }
  if (positionHistory[currentKey] >= 3) { gameOver = true; setStatus("Draw by threefold repetition.", false); return; }
  if (inCheck) { setStatus(`${currentName} is in check!`, true); }
  else { setStatus(`${currentName} to move.`, false); }
}


function setStatus(text, isAlert) {
  statusEl.textContent = text;
  statusEl.classList.toggle("alert", isAlert);
}

function openPromotionModal(move) {
  pendingPromotion = move;
  promoChoicesEl.innerHTML = "";
  const types = ["Q", "R", "B", "N"];
  for (const t of types) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "promo-btn";
    btn.textContent = PIECE_SYMBOLS[turn][t];
    btn.setAttribute("aria-label", t);
    btn.addEventListener("click", () => {
      const chosenMove = pendingPromotion;
      pendingPromotion = null;
      promoModalEl.classList.add("hidden");
      finalizeMove(chosenMove, t);
    });
    promoChoicesEl.appendChild(btn);
  }
  promoModalEl.classList.remove("hidden");
}

// ===== HUMVEE DEPLOY (special selection, 5-turn cooldown) =====
const HUMVEE_DEPLOY_COOLDOWN = 5; // turns of the Humvee's own team between deploys
function updateDeployButton(){
  if (!deployBtnEl) return;
  const sel = selectedSquare && board[selectedSquare.r] ? board[selectedSquare.r][selectedSquare.c] : null;
  const isHumvee = sel && sel.type === "V" && sel.color === turn && !gameOver && !pendingPromotion && !aiThinking;
  if (!isHumvee) { deployBtnEl.classList.add("hidden"); return; }
  const cd = sel.deployCd || 0;
  deployBtnEl.classList.remove("hidden");
  deployBtnEl.disabled = cd > 0;
  deployBtnEl.textContent = cd > 0
    ? `⏳ Deploy Pawns in ${cd} turn${cd === 1 ? "" : "s"}`
    : "🚙 Deploy 3 Pawns";
}
function deployHumveePawns(){
  if (gameOver || pendingPromotion || aiThinking) return;
  if (!selectedSquare) return;
  const { r, c } = selectedSquare;
  const hv = board[r] && board[r][c];
  if (!hv || hv.type !== "V" || hv.color !== turn) return;
  if ((hv.deployCd || 0) > 0) return;
  const spots = [];
  for (let dr=-1; dr<=1; dr++) for (let dc=-1; dc<=1; dc++) {
    if (!dr && !dc) continue;
    const nr = r + dr, nc = c + dc;
    if (inBounds(nr, nc) && !board[nr][nc]) spots.push([nr, nc]);
  }
  for (let i = spots.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [spots[i], spots[j]] = [spots[j], spots[i]]; }
  const placed = spots.slice(0, 3);
  for (const [nr, nc] of placed) board[nr][nc] = { color: hv.color, type: "P" };
  if (placed.length) {
    hv.deployCd = HUMVEE_DEPLOY_COOLDOWN; // cooldown starts only if pawns actually spawned
    setStatus(`🚙 Humvee deployed ${placed.length} pawn${placed.length === 1 ? "" : "s"}! It can deploy again in ${HUMVEE_DEPLOY_COOLDOWN} of its team's turns.`, false);
  } else {
    setStatus("🚙 Humvee tried to deploy, but every square around it is taken — no cooldown used.", false);
  }
  invalidateHeroCache(); // new pawns change who can attack a hero
  renderBoard(); // selection is kept, so you can still move the Humvee this turn
  if (placed.length) sendOnlineSync(); // online: deployed pawns appear on the other player's board
}

// ---------- Star Destroyer superlaser ----------
// Fires from any cell of the 3x2 footprint along queen-like rays. The first
// occupied square on a ray is the only valid target — a piece behind another
// piece can't be hit. PATCH: the King can never be a target.
function canSuperlaserTarget(srcBoard, sr, sc, targetR, targetC, ship){
  const targetResolved = resolvePieceAt(srcBoard, targetR, targetC);
  if (!targetResolved || targetResolved.piece.color === ship.color) return false;
  if (targetResolved.piece.type === "K") return false;
  if (isHeroPiece(targetResolved.piece)) return false; // heroes are immune to special attacks
  const ownCells = new Set(footprintCells(sr, sc, ship).map(x => x.r + "," + x.c));
  for (const origin of footprintCells(sr, sc, ship)) {
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
      if (!dr && !dc) continue;
      let r = origin.r + dr, c = origin.c + dc;
      while (inBounds(r, c)) {
        const key = r + "," + c;
        if (ownCells.has(key)) { r += dr; c += dc; continue; }
        const occupant = srcBoard[r][c];
        if (occupant) {
          const hit = resolvePieceAt(srcBoard, r, c);
          if (hit && hit.r === targetResolved.r && hit.c === targetResolved.c) return true;
          break;
        }
        r += dr; c += dc;
      }
    }
  }
  return false;
}
function getSuperlaserTargets(r, c, ship){
  const out = [];
  for (let rr = 0; rr < BOARD_H; rr++) for (let cc = 0; cc < BOARD_W; cc++) {
    const p = board[rr][cc];
    if (!p || p.type === "X" || p.color === ship.color || p.type === "K") continue;
    if (canSuperlaserTarget(board, r, c, rr, cc, ship)) out.push({ r: rr, c: cc });
  }
  return out;
}
function getLogicalCellRect(r, c){
  const displayR = flipped ? BOARD_H - 1 - r : r;
  const displayC = flipped ? BOARD_W - 1 - c : c;
  const square = boardEl.children[displayR * BOARD_W + displayC];
  return square ? square.getBoundingClientRect() : null;
}
function getPieceVisualRect(r, c, piece){
  const rects = footprintCells(r, c, piece).map(cell => getLogicalCellRect(cell.r, cell.c)).filter(Boolean);
  if (!rects.length) return null;
  const left = Math.min(...rects.map(x => x.left)), top = Math.min(...rects.map(x => x.top));
  const right = Math.max(...rects.map(x => x.right)), bottom = Math.max(...rects.map(x => x.bottom));
  return { left, top, right, bottom, width: right - left, height: bottom - top };
}
function animateSuperlaser(from, to, ship, targetPiece){
  try {
    const sourceRect = getPieceVisualRect(from.r, from.c, ship);
    const targetRect = getPieceVisualRect(to.r, to.c, targetPiece);
    if (!sourceRect || !targetRect) return;
    const x1 = (sourceRect.left + sourceRect.right) / 2, y1 = (sourceRect.top + sourceRect.bottom) / 2;
    const x2 = (targetRect.left + targetRect.right) / 2, y2 = (targetRect.top + targetRect.bottom) / 2;
    const dx = x2 - x1, dy = y2 - y1;
    const angle = Math.atan2(dy, dx), length = Math.hypot(dx, dy);
    const beam = document.createElement("div");
    beam.className = "superlaser-beam";
    Object.assign(beam.style, {
      position: "fixed", left: x1 + "px", top: y1 + "px",
      width: length + "px", height: "12px",
      transform: `translateY(-50%) rotate(${angle}rad) scaleX(1)`,
      transformOrigin: "0 50%", zIndex: "99999", pointerEvents: "none",
      borderRadius: "999px",
      background: "linear-gradient(180deg, #f2ffe0 0%, #9dff45 28%, #24e600 55%, #d8ffb8 100%)",
      boxShadow: "0 0 8px 3px #baff70, 0 0 22px 9px rgba(75,255,20,.9), 0 0 48px 16px rgba(40,220,0,.55)",
      opacity: "1"
    });
    document.body.appendChild(beam);
    const fullTransform = `translateY(-50%) rotate(${angle}rad) scaleX(1)`;
    const startTransform = `translateY(-50%) rotate(${angle}rad) scaleX(0.01)`;
    beam.animate([
      { transform: startTransform, opacity: 0.15, filter: "brightness(1.2)" },
      { transform: fullTransform, opacity: 1, filter: "brightness(2.2)", offset: 0.22 },
      { transform: fullTransform, opacity: 0.95, filter: "brightness(1.6)", offset: 0.78 },
      { transform: fullTransform, opacity: 0, filter: "brightness(1)" }
    ], { duration: 850, easing: "ease-out" });
    setTimeout(() => beam.remove(), 900);
  } catch (e) { /* a beam glitch must never break the shot */ }
}
// A special action IS a turn: cooldowns tick exactly once, the turn passes,
// check/mate/draw are evaluated, and the AI chain continues — just like finalizeMove.
function finishSpecialAction(color, label, cooldownPiece = null, capturedCount = 0, lastMoveObj = null, cooldownField = null, cooldownTurns = 0){
  enPassantTarget = null; // en passant only lives for one turn — a special action still uses up that turn
  for (const row of board) for (const p of row) {
    if (p && p.color === color) {
      if (p.deployCd > 0) p.deployCd--;
      if (p.superlaserCd > 0) p.superlaserCd--;
      if (p.hellfireCd > 0) p.hellfireCd--;
      if (p.artilleryCd > 0) p.artilleryCd--;
      if (p.nukeCd > 0) p.nukeCd--;
    }
  }
  if (cooldownPiece) {
    if (cooldownField) cooldownPiece[cooldownField] = cooldownTurns; // Hellfire (3) / artillery (4)
    else cooldownPiece.superlaserCd = 4; // superlaser, the original caller
  }
  const nextTeam = getNextTeam(color, board);
  if (capturedCount > 0) halfMoveClock = 0; else halfMoveClock++;
  if (color === "w") {
    moveLog.push({ moveNumber: fullMoveNumber, white: label });
  } else {
    if (!moveLog.length) moveLog.push({ moveNumber: fullMoveNumber });
    moveLog[moveLog.length - 1][color] = label;
    if (nextTeam === "w") fullMoveNumber++;
  }
  lastMove = lastMoveObj;
  selectedSquare = null; legalMovesForSelected = []; specialMode = null;
  turn = nextTeam;
  recordPosition();
  const check = isInCheck(board, turn);
  const moves = getAllLegalMoves(turn);
  evaluateGameState(check, moves.length === 0);
  renderAll();
  maybeTriggerAI();
  sendOnlineSync(); // online: special attacks / transforms sync too
}
function doSuperlaserFire(sr, sc, targetR, targetC, animate = true){
  const ship = board[sr] && board[sr][sc];
  if (!ship || ship.type !== "S" || ship.color !== turn) return false;
  if ((ship.superlaserCd || 0) > 0) return false;
  const target = resolvePieceAt(board, targetR, targetC);
  if (!target || !canSuperlaserTarget(board, sr, sc, targetR, targetC, ship)) return false;
  const victim = target.piece;
  if (animate) animateSuperlaser({ r: sr, c: sc }, { r: target.r, c: target.c }, ship, victim);
  if (victim.hullId) {
    for (let rr = 0; rr < BOARD_H; rr++) for (let cc = 0; cc < BOARD_W; cc++) {
      const q = board[rr][cc]; if (q && q.hullId === victim.hullId) board[rr][cc] = null;
    }
  } else {
    for (const row of board) for (let cc = 0; cc < row.length; cc++) if (row[cc] === victim) row[cc] = null;
  }
  if (!captured[ship.color]) captured[ship.color] = [];
  captured[ship.color].push(victim);
  setStatus("SUPERLASER FIRED — target destroyed.", true);
  invalidateHeroCache();
  finishSpecialAction(ship.color, "S☄", ship, 1, { from: { r: sr, c: sc }, to: { r: target.r, c: target.c }, fromFootprint: footprintCells(sr, sc, ship) });
  return true;
}
function startSuperlaserMode(){
  if (!selectedSquare) return;
  const ship = board[selectedSquare.r] && board[selectedSquare.r][selectedSquare.c];
  if (!ship || ship.type !== "S" || ship.color !== turn || (ship.superlaserCd || 0) > 0) return;
  specialMode = "superlaser";
  setStatus("SUPERLASER CHARGED — select an enemy piece with a clear beam path.", true);
  renderBoard();
}

// ---------- Helicopter: Hellfire rocket barrage ----------
// Hits any enemy piece within 3 squares in ANY direction (Chebyshev distance),
// except Kings and heroes. Rockets arc over pieces — no line of sight needed.
// Cooldown: 3 of the Helicopter's own team's turns.
function canHellfireTarget(srcBoard, hr, hc, targetR, targetC, heli){
  const targetResolved = resolvePieceAt(srcBoard, targetR, targetC);
  if (!targetResolved || targetResolved.piece.color === heli.color) return false;
  if (targetResolved.piece.type === "K") return false;
  if (isHeroPiece(targetResolved.piece)) return false;
  const dr = Math.abs(targetResolved.r - hr), dc = Math.abs(targetResolved.c - hc);
  return Math.max(dr, dc) <= 3;
}
function getHellfireTargets(r, c, heli){
  const out = [];
  for (let rr = 0; rr < BOARD_H; rr++) for (let cc = 0; cc < BOARD_W; cc++) {
    const p = board[rr][cc];
    if (!p || p.type === "X" || p.color === heli.color) continue;
    if (canHellfireTarget(board, r, c, rr, cc, heli)) out.push({ r: rr, c: cc });
  }
  return out;
}
// Deletes one whole piece by identity (hull-aware, like the superlaser).
// Hellfire/artillery victims are never heroes, but this is free insurance.
function removePieceEverywhere(victim){
  if (victim.hullId) {
    for (let rr = 0; rr < BOARD_H; rr++) for (let cc = 0; cc < BOARD_W; cc++) {
      const q = board[rr][cc]; if (q && q.hullId === victim.hullId) board[rr][cc] = null;
    }
  } else {
    for (const row of board) for (let cc = 0; cc < row.length; cc++) if (row[cc] === victim) row[cc] = null;
  }
}
function doHellfireFire(hr, hc, targetR, targetC, animate = true){
  const heli = board[hr] && board[hr][hc];
  if (!heli || heli.type !== "H" || heli.color !== turn) return false;
  if ((heli.hellfireCd || 0) > 0) return false;
  const target = resolvePieceAt(board, targetR, targetC);
  if (!target || !canHellfireTarget(board, hr, hc, targetR, targetC, heli)) return false;
  const victim = target.piece;
  if (animate) animateHellfire({ r: hr, c: hc }, { r: target.r, c: target.c }, heli, victim);
  removePieceEverywhere(victim);
  if (!captured[heli.color]) captured[heli.color] = [];
  captured[heli.color].push(victim);
  setStatus("🚀 HELLFIRE BARRAGE — target destroyed.", true);
  invalidateHeroCache();
  finishSpecialAction(heli.color, "H🚀", heli, 1, { from: { r: hr, c: hc }, to: { r: target.r, c: target.c }, fromFootprint: [{ r: hr, c: hc }] }, "hellfireCd", 3);
  return true;
}
function startHellfireMode(){
  if (!selectedSquare) return;
  const heli = board[selectedSquare.r] && board[selectedSquare.r][selectedSquare.c];
  if (!heli || heli.type !== "H" || heli.color !== turn || (heli.hellfireCd || 0) > 0) return;
  specialMode = "hellfire";
  setStatus("🚀 HELLFIRE ARMED — pick any enemy piece within 3 squares (not a King or a hero).", true);
  renderBoard();
}

// ---------- Cannon: long-range artillery ----------
// Hits any enemy piece ANYWHERE on the board, except Kings, Queens and heroes.
// The shell arcs high over everything — no line of sight needed.
// Cooldown: 4 of the Cannon's own team's turns.
function canArtilleryTarget(srcBoard, cr, cc, targetR, targetC, cannon){
  const targetResolved = resolvePieceAt(srcBoard, targetR, targetC);
  if (!targetResolved || targetResolved.piece.color === cannon.color) return false;
  if (targetResolved.piece.type === "K" || targetResolved.piece.type === "Q") return false;
  if (isHeroPiece(targetResolved.piece)) return false;
  return true;
}
function getArtilleryTargets(r, c, cannon){
  const out = [];
  for (let rr = 0; rr < BOARD_H; rr++) for (let cc = 0; cc < BOARD_W; cc++) {
    const p = board[rr][cc];
    if (!p || p.type === "X" || p.color === cannon.color) continue;
    if (canArtilleryTarget(board, r, c, rr, cc, cannon)) out.push({ r: rr, c: cc });
  }
  return out;
}
function doArtilleryFire(cr, cc, targetR, targetC, animate = true){
  const cannon = board[cr] && board[cr][cc];
  if (!cannon || cannon.type !== "C" || cannon.color !== turn) return false;
  if ((cannon.artilleryCd || 0) > 0) return false;
  const target = resolvePieceAt(board, targetR, targetC);
  if (!target || !canArtilleryTarget(board, cr, cc, targetR, targetC, cannon)) return false;
  const victim = target.piece;
  if (animate) animateArtillery({ r: cr, c: cc }, { r: target.r, c: target.c }, cannon, victim);
  removePieceEverywhere(victim);
  if (!captured[cannon.color]) captured[cannon.color] = [];
  captured[cannon.color].push(victim);
  setStatus("💣 ARTILLERY FIRE — target destroyed.", true);
  invalidateHeroCache();
  finishSpecialAction(cannon.color, "C💣", cannon, 1, { from: { r: cr, c: cc }, to: { r: target.r, c: target.c }, fromFootprint: [{ r: cr, c: cc }] }, "artilleryCd", 4);
  return true;
}
function startArtilleryMode(){
  if (!selectedSquare) return;
  const cannon = board[selectedSquare.r] && board[selectedSquare.r][selectedSquare.c];
  if (!cannon || cannon.type !== "C" || cannon.color !== turn || (cannon.artilleryCd || 0) > 0) return;
  specialMode = "artillery";
  setStatus("💣 ARTILLERY ARMED — pick any enemy piece anywhere on the board (not a King, Queen, or hero).", true);
  renderBoard();
}

// ---------- The Dictator: 3x3 nuclear strike ----------
// Pick ANY square on the board as ground zero: everything in the 3x3 around it
// is vaporized — YOUR pieces too (friendly fire is real). Kings and heroes
// (Star Destroyer, Megatron) survive, like with every other special attack.
// Rules: ground zero must be 2+ squares from the launcher (it can't nuke
// itself), the blast must hit at least one enemy, and it can't leave your own
// King in check. Cooldown: 6 of the launcher's own team's turns.
const NUKE_COOLDOWN = 6;
function nukeBlastCells(centerR, centerC){
  const cells = [];
  for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
    const r = centerR + dr, c = centerC + dc;
    if (inBounds(r, c)) cells.push({ r, c });
  }
  return cells;
}
// Returns { victims:[{r,c,piece}], enemyValue, friendlyValue } for a legal strike, else null.
function getNukeStrike(srcBoard, lr, lc, centerR, centerC, launcher){
  if (!inBounds(centerR, centerC)) return null;
  if (Math.max(Math.abs(centerR - lr), Math.abs(centerC - lc)) < 2) return null; // launcher would be inside its own blast
  const seen = new Set();
  const victims = [];
  let enemyValue = 0, friendlyValue = 0, enemies = 0;
  for (const cell of nukeBlastCells(centerR, centerC)) {
    if (!srcBoard[cell.r][cell.c]) continue;
    const hit = resolvePieceAt(srcBoard, cell.r, cell.c);
    if (!hit) continue;
    const key = hit.r + "," + hit.c;
    if (seen.has(key)) continue; // a ship covering several blast squares counts once
    seen.add(key);
    if (hit.piece.type === "K" || hit.piece.type === "X" || isHeroPiece(hit.piece)) continue; // Kings & heroes survive
    if (hit.r === lr && hit.c === lc) continue;
    victims.push(hit);
    const val = PIECE_VALUES[hit.piece.type] || 0;
    if (hit.piece.color === launcher.color) friendlyValue += val;
    else { enemyValue += val; enemies++; }
  }
  if (!enemies) return null; // must hit at least one enemy
  const after = cloneBoard(srcBoard);
  for (const v of victims) after[v.r][v.c] = null;
  if (isInCheck(after, launcher.color)) return null; // can't blow open (or ignore a check on) your own King
  return { victims, enemyValue, friendlyValue };
}
function getNukeTargets(r, c, launcher){
  const out = [];
  for (let rr = 0; rr < BOARD_H; rr++) for (let cc = 0; cc < BOARD_W; cc++) {
    if (getNukeStrike(board, r, c, rr, cc, launcher)) out.push({ r: rr, c: cc });
  }
  return out;
}
function doNukeLaunch(lr, lc, centerR, centerC, animate = true){
  const launcher = board[lr] && board[lr][lc];
  if (!launcher || launcher.type !== "L" || launcher.color !== turn) return false;
  if ((launcher.nukeCd || 0) > 0) return false;
  const strike = getNukeStrike(board, lr, lc, centerR, centerC, launcher);
  if (!strike) return false;
  if (animate) animateNuke({ r: lr, c: lc }, { r: centerR, c: centerC }, launcher, strike.victims);
  let lostOwn = 0;
  for (const v of strike.victims) {
    // A rook vaporized on its home corner takes that castling right with it.
    if (v.piece.type === "R") {
      if (v.r === BOARD_H - 1 && v.c === 0) castlingRights.wQ = false;
      if (v.r === BOARD_H - 1 && v.c === BOARD_W - 1) castlingRights.wK = false;
      if (v.r === 0 && v.c === 0) castlingRights.bQ = false;
      if (v.r === 0 && v.c === BOARD_W - 1) castlingRights.bK = false;
    }
    removePieceEverywhere(v.piece);
    if (v.piece.color === launcher.color) { lostOwn++; continue; } // friendly losses aren't captures
    if (!captured[launcher.color]) captured[launcher.color] = [];
    captured[launcher.color].push(v.piece);
  }
  const total = strike.victims.length;
  const msg = `☢️ NUCLEAR STRIKE on ${coordToAlgebraic(centerR, centerC)} — ${total} piece${total === 1 ? "" : "s"} vaporized${lostOwn ? ` (${lostOwn} of them yours)` : ""}.`;
  setStatus(msg, true);
  invalidateHeroCache();
  finishSpecialAction(launcher.color, "L☢" + coordToAlgebraic(centerR, centerC), launcher, total, { from: { r: lr, c: lc }, to: { r: centerR, c: centerC }, fromFootprint: [{ r: lr, c: lc }] }, "nukeCd", NUKE_COOLDOWN);
  // Keep the strike report on screen (unless it's check/mate, or the AI took over the status line).
  if (!gameOver && !aiThinking && !statusEl.classList.contains("alert")) {
    setStatus(`${msg} ${TEAM_NAME[turn] || turn} to move.`, true);
    sendOnlineSync();
  }
  return true;
}
function startNukeMode(){
  if (!selectedSquare) return;
  const launcher = board[selectedSquare.r] && board[selectedSquare.r][selectedSquare.c];
  if (!launcher || launcher.type !== "L" || launcher.color !== turn || (launcher.nukeCd || 0) > 0) return;
  if (!getNukeTargets(selectedSquare.r, selectedSquare.c, launcher).length) {
    setStatus("☢️ No legal target right now — the blast must hit an enemy, land 2+ squares away, and not leave your King in check.", true);
    return;
  }
  specialMode = "nuke";
  setStatus("☢️ NUKE ARMED — click ground zero (yellow squares). The 3×3 blast destroys EVERYTHING there, your pieces too. Kings and heroes survive.", true);
  renderBoard();
}
// Desktop hover: tint the 3x3 blast zone around the square under the mouse.
function clearNukePreview(){
  for (const el of boardEl.querySelectorAll(".nuke-zone")) el.classList.remove("nuke-zone");
}
function previewNukeZone(centerR, centerC){
  clearNukePreview();
  if (specialMode !== "nuke" || !selectedSquare) return;
  const launcher = board[selectedSquare.r] && board[selectedSquare.r][selectedSquare.c];
  if (!launcher || !getNukeStrike(board, selectedSquare.r, selectedSquare.c, centerR, centerC, launcher)) return;
  for (const cell of nukeBlastCells(centerR, centerC)) {
    const displayR = flipped ? BOARD_H - 1 - cell.r : cell.r;
    const displayC = flipped ? BOARD_W - 1 - cell.c : cell.c;
    const sq = boardEl.children[displayR * BOARD_W + displayC];
    if (sq) sq.classList.add("nuke-zone");
  }
}

// ---------- Shared special-attack animation helpers ----------
function explodeAt(x, y, scale){
  try {
    const flash = document.createElement("div");
    flash.className = "explosion-flash";
    Object.assign(flash.style, { left: x + "px", top: y + "px" });
    document.body.appendChild(flash);
    flash.animate([
      { transform: "translate(-50%,-50%) scale(0.2)", opacity: 1 },
      { transform: `translate(-50%,-50%) scale(${scale})`, opacity: 0 }
    ], { duration: 600, easing: "ease-out", fill: "forwards" });
    const ring = document.createElement("div");
    ring.className = "explosion-ring";
    Object.assign(ring.style, { left: x + "px", top: y + "px" });
    document.body.appendChild(ring);
    ring.animate([
      { transform: "translate(-50%,-50%) scale(0.1)", opacity: 0.95 },
      { transform: `translate(-50%,-50%) scale(${scale * 1.6})`, opacity: 0 }
    ], { duration: 700, easing: "ease-out", fill: "forwards" });
    for (let i = 0; i < 10; i++) {
      const ember = document.createElement("div");
      ember.className = "explosion-ember";
      Object.assign(ember.style, { left: x + "px", top: y + "px" });
      document.body.appendChild(ember);
      const ang = (i / 10) * Math.PI * 2 + Math.random() * 0.5;
      const dist = (40 + Math.random() * 70) * scale;
      ember.animate([
        { transform: "translate(-50%,-50%)", opacity: 1 },
        { transform: `translate(${Math.cos(ang) * dist - 3}px, ${Math.sin(ang) * dist - 3}px)`, opacity: 0 }
      ], { duration: 500 + Math.random() * 300, easing: "ease-out", fill: "forwards" });
      setTimeout(() => ember.remove(), 900);
    }
    const wrapper = boardEl && boardEl.parentElement;
    if (wrapper) { wrapper.classList.add("board-shake"); setTimeout(() => wrapper.classList.remove("board-shake"), 350); }
    setTimeout(() => { flash.remove(); ring.remove(); }, 800);
  } catch (e) { /* an effect glitch must never break the shot */ }
}
// A volley of 7 rockets arcing into the target, then one big explosion.
function animateHellfire(from, to, heli, targetPiece){
  try {
    const sourceRect = getPieceVisualRect(from.r, from.c, heli);
    const targetRect = getPieceVisualRect(to.r, to.c, targetPiece);
    if (!sourceRect || !targetRect) return;
    const x1 = (sourceRect.left + sourceRect.right) / 2, y1 = (sourceRect.top + sourceRect.bottom) / 2;
    const x2 = (targetRect.left + targetRect.right) / 2, y2 = (targetRect.top + targetRect.bottom) / 2;
    const angle = Math.atan2(y2 - y1, x2 - x1);
    for (let i = 0; i < 7; i++) {
      const rocket = document.createElement("div");
      rocket.className = "hellfire-rocket";
      Object.assign(rocket.style, { left: x1 + "px", top: y1 + "px", transform: `translate(-50%,-50%) rotate(${angle}rad)` });
      document.body.appendChild(rocket);
      const jitter = (i - 3) * 6;
      const anim = rocket.animate([
        { left: x1 + "px", top: y1 + "px", offset: 0 },
        { left: ((x1 + x2) / 2 + jitter) + "px", top: (Math.min(y1, y2) - 110 - Math.random() * 40) + "px", offset: 0.5 },
        { left: (x2 + jitter) + "px", top: y2 + "px", offset: 1 }
      ], { duration: 650, delay: i * 90, easing: "ease-in", fill: "forwards" });
      anim.onfinish = () => rocket.remove();
    }
    setTimeout(() => explodeAt(x2, y2, 1.2), 650 + 6 * 90);
  } catch (e) { /* an effect glitch must never break the shot */ }
}
// One big shell on a high arc, smoke puffs along the way, then a bigger explosion.
function animateArtillery(from, to, cannon, targetPiece){
  try {
    const sourceRect = getPieceVisualRect(from.r, from.c, cannon);
    const targetRect = getPieceVisualRect(to.r, to.c, targetPiece);
    if (!sourceRect || !targetRect) return;
    const x1 = (sourceRect.left + sourceRect.right) / 2, y1 = (sourceRect.top + sourceRect.bottom) / 2;
    const x2 = (targetRect.left + targetRect.right) / 2, y2 = (targetRect.top + targetRect.bottom) / 2;
    for (let i = 1; i <= 5; i++) {
      const t = i / 6;
      const px = x1 + (x2 - x1) * t;
      const py = y1 + (y2 - y1) * t - Math.sin(t * Math.PI) * 200;
      const puff = document.createElement("div");
      puff.className = "artillery-smoke";
      Object.assign(puff.style, { left: px + "px", top: py + "px" });
      document.body.appendChild(puff);
      puff.animate([
        { transform: "translate(-50%,-50%) scale(0.4)", opacity: 0.7 },
        { transform: "translate(-50%,-50%) scale(2.2)", opacity: 0 }
      ], { duration: 900, delay: 150 + i * 120, easing: "ease-out" });
      setTimeout(() => puff.remove(), 1300 + i * 120);
    }
    const shell = document.createElement("div");
    shell.className = "artillery-shell";
    Object.assign(shell.style, { left: x1 + "px", top: y1 + "px" });
    document.body.appendChild(shell);
    const anim = shell.animate([
      { left: x1 + "px", top: y1 + "px", offset: 0 },
      { left: ((x1 + x2) / 2) + "px", top: (Math.min(y1, y2) - 200) + "px", offset: 0.5 },
      { left: x2 + "px", top: y2 + "px", offset: 1 }
    ], { duration: 1050, easing: "ease-in", fill: "forwards" });
    anim.onfinish = () => { shell.remove(); explodeAt(x2, y2, 1.8); };
  } catch (e) { /* an effect glitch must never break the shot */ }
}
// Missile climbs off the launcher, arcs over the board, dives onto ground zero:
// white flash, fireball filling the 3x3, shockwave, mushroom cloud, big shake.
// Every effect lives in a layer that FOLLOWS the board, so it stays on ground
// zero even when the page layout shifts (e.g. the Launch button hiding).
// The doomed pieces are shown as "ghosts" until the missile actually lands.
function animateNuke(from, center, launcher, victims){
  try {
    const wrapper = boardEl && boardEl.parentElement;
    if (!wrapper) return;
    const base = wrapper.getBoundingClientRect();
    const local = (rect) => rect && { left: rect.left - base.left, top: rect.top - base.top, right: rect.right - base.left, bottom: rect.bottom - base.top, width: rect.width, height: rect.height };
    const sourceRect = local(getPieceVisualRect(from.r, from.c, launcher));
    const centerRect = local(getLogicalCellRect(center.r, center.c));
    const zoneRects = nukeBlastCells(center.r, center.c).map(cell => local(getLogicalCellRect(cell.r, cell.c))).filter(Boolean);
    if (!sourceRect || !centerRect || !zoneRects.length) return;
    const zl = Math.min(...zoneRects.map(x => x.left)), zt = Math.min(...zoneRects.map(x => x.top));
    const zr = Math.max(...zoneRects.map(x => x.right)), zb = Math.max(...zoneRects.map(x => x.bottom));
    const x1 = (sourceRect.left + sourceRect.right) / 2, y1 = (sourceRect.top + sourceRect.bottom) / 2;
    const x2 = (centerRect.left + centerRect.right) / 2, y2 = (centerRect.top + centerRect.bottom) / 2;
    const sq = centerRect.width;
    const midX = (x1 + x2) / 2, peakY = Math.min(y1, y2) - Math.max(220, sq * 4);
    const dir = x2 >= x1 ? 1 : -1;
    const reduceMotion = typeof window !== "undefined" && window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const FLIGHT = 1300, TOTAL = FLIGHT + 2500;

    // Effects layer pinned to the board's top-left corner, re-pinned every frame.
    const layer = document.createElement("div");
    layer.className = "nuke-fx-layer";
    document.body.appendChild(layer);
    let alive = true;
    const pin = () => {
      if (!alive) return;
      const r = wrapper.getBoundingClientRect();
      layer.style.left = r.left + "px"; layer.style.top = r.top + "px";
      requestAnimationFrame(pin);
    };
    pin();
    setTimeout(() => { alive = false; layer.remove(); }, TOTAL);
    const fx = (cls, style) => { const el = document.createElement("div"); el.className = cls; Object.assign(el.style, style || {}); layer.appendChild(el); return el; };

    // Ghosts of the pieces about to be vaporized (the real ones are already gone from the board)
    const ghosts = [];
    for (const v of (victims || [])) {
      const rect = local(getLogicalCellRect(v.r, v.c));
      if (!rect) continue;
      const g = fx("nuke-ghost", { left: rect.left + "px", top: rect.top + "px", width: rect.width + "px", height: rect.height + "px" });
      const p = v.piece;
      if (CUSTOM_PIECES[p.type]) {
        const img = document.createElement("img");
        img.src = CUSTOM_PIECES[p.type].img; img.alt = ""; img.draggable = false;
        g.appendChild(img);
      } else {
        const span = document.createElement("span");
        span.className = `piece ${TEAM_CLASS[p.color] || "white"}`;
        span.textContent = (PIECE_SYMBOLS[p.color] && PIECE_SYMBOLS[p.color][p.type]) || p.type;
        span.style.fontSize = Math.floor(rect.width * 0.72) + "px";
        g.appendChild(span);
      }
      ghosts.push(g);
    }

    // Missile + smoke trail
    const missile = fx("nuke-missile", { left: x1 + "px", top: y1 + "px", width: Math.max(30, sq * 0.75) + "px", height: Math.max(10, sq * 0.22) + "px" });
    const flight = missile.animate([
      { left: x1 + "px", top: y1 + "px", transform: "translate(-50%,-50%) rotate(-90deg)", offset: 0 },
      { left: midX + "px", top: peakY + "px", transform: `translate(-50%,-50%) rotate(${dir > 0 ? 0 : -180}deg)`, offset: 0.5 },
      { left: x2 + "px", top: y2 + "px", transform: `translate(-50%,-50%) rotate(${dir > 0 ? 90 : -270}deg)`, offset: 1 }
    ], { duration: FLIGHT, easing: "ease-in", fill: "forwards" });
    flight.onfinish = () => missile.remove();
    for (let i = 1; i <= 9; i++) {
      const t = i / 10;
      const px = t < 0.5 ? x1 + (midX - x1) * t * 2 : midX + (x2 - midX) * (t - 0.5) * 2;
      const py = t < 0.5 ? y1 + (peakY - y1) * t * 2 : peakY + (y2 - peakY) * (t - 0.5) * 2;
      const puff = fx("nuke-smoke", { left: px + "px", top: py + "px", opacity: "0" });
      puff.animate([
        { transform: "translate(-50%,-50%) scale(0.4)", opacity: 0.75 },
        { transform: "translate(-50%,-50%) scale(2.6)", opacity: 0 }
      ], { duration: 1100, delay: FLIGHT * Math.pow(t, 1.6), easing: "ease-out" });
    }

    setTimeout(() => {
      for (const g of ghosts) g.remove();
      const now = wrapper.getBoundingClientRect();
      // Flash (skipped for reduced-motion users) — full screen, so it lives on body
      if (!reduceMotion) {
        const flash = document.createElement("div");
        flash.className = "nuke-flash";
        flash.style.setProperty("--x", (now.left + x2) + "px"); flash.style.setProperty("--y", (now.top + y2) + "px");
        document.body.appendChild(flash);
        flash.animate([{ opacity: 0.8 }, { opacity: 0 }], { duration: 650, easing: "ease-out", fill: "forwards" });
        setTimeout(() => flash.remove(), 700);
      }
      // The 3x3 zone glows and burns out
      const glow = fx("nuke-zone-glow", { left: zl + "px", top: zt + "px", width: (zr - zl) + "px", height: (zb - zt) + "px" });
      glow.animate([{ opacity: 1 }, { opacity: 0.9, offset: 0.4 }, { opacity: 0 }], { duration: 1700, easing: "ease-out", fill: "forwards" });
      // Fireball
      const fbSize = (zr - zl) * 1.15;
      const fireball = fx("nuke-fireball", { left: x2 + "px", top: y2 + "px", width: fbSize + "px", height: fbSize + "px" });
      fireball.animate([
        { transform: "translate(-50%,-50%) scale(0.1)", opacity: 1 },
        { transform: "translate(-50%,-50%) scale(1.1)", opacity: 1, offset: 0.35 },
        { transform: "translate(-50%,-50%) scale(1.25)", opacity: 0 }
      ], { duration: 1200, easing: "ease-out", fill: "forwards" });
      // Shockwave
      const ring = fx("nuke-shockwave", { left: x2 + "px", top: y2 + "px", width: fbSize + "px", height: fbSize + "px" });
      ring.animate([
        { transform: "translate(-50%,-50%) scale(0.2)", opacity: 1 },
        { transform: "translate(-50%,-50%) scale(3.2)", opacity: 0 }
      ], { duration: 1000, easing: "ease-out", fill: "forwards" });
      // Mushroom cloud: stem grows up from ground zero, cap rises and spreads
      const stemW = sq * 0.7, stemH = sq * 2.4;
      const stem = fx("nuke-cloud-stem", { left: (x2 - stemW / 2) + "px", top: (y2 - stemH) + "px", width: stemW + "px", height: stemH + "px" });
      stem.animate([
        { transform: "scaleY(0.05)", opacity: 0.95 },
        { transform: "scaleY(1)", opacity: 0.9, offset: 0.4 },
        { transform: "scaleY(1.05)", opacity: 0 }
      ], { duration: 2300, easing: "ease-out", fill: "forwards" });
      const capW = sq * 2.8, capH = sq * 1.5;
      const cap = fx("nuke-cloud-cap", { left: x2 + "px", top: y2 + "px", width: capW + "px", height: capH + "px" });
      cap.animate([
        { transform: "translate(-50%,-50%) scale(0.2)", opacity: 0.95 },
        { transform: `translate(-50%, calc(-50% - ${stemH}px)) scale(1)`, opacity: 0.95, offset: 0.4 },
        { transform: `translate(-50%, calc(-50% - ${stemH * 1.12}px)) scale(1.2)`, opacity: 0 }
      ], { duration: 2300, easing: "ease-out", fill: "forwards" });
      // Embers + extra-hard shake
      explodeAt(now.left + x2, now.top + y2, 2.4);
      if (!reduceMotion) { wrapper.classList.add("board-shake-big"); setTimeout(() => wrapper.classList.remove("board-shake-big"), 650); }
    }, FLIGHT);
  } catch (e) { /* an effect glitch must never break the strike */ }
}
function updateSpecialButtons(){
  const sel = selectedSquare && board[selectedSquare.r] ? board[selectedSquare.r][selectedSquare.c] : null;
  const active = !!sel && sel.color === turn && !gameOver && !pendingPromotion && !aiThinking;
  if (superlaserBtnEl) {
    const showLaser = active && sel.type === "S";
    superlaserBtnEl.classList.toggle("hidden", !showLaser);
    if (showLaser) {
      const cd = sel.superlaserCd || 0;
      superlaserBtnEl.disabled = cd > 0;
      superlaserBtnEl.textContent = cd > 0 ? `⏳ Superlaser recharging (${cd})` : "☄️ Fire Superlaser";
    }
  }
  if (hellfireBtnEl) {
    const showHell = active && sel.type === "H";
    hellfireBtnEl.classList.toggle("hidden", !showHell);
    if (showHell) {
      const cd = sel.hellfireCd || 0;
      hellfireBtnEl.disabled = cd > 0;
      hellfireBtnEl.textContent = cd > 0 ? `⏳ Hellfire recharging (${cd})` : "🚀 Hellfire Barrage";
    }
  }
  if (artilleryBtnEl) {
    const showArt = active && sel.type === "C";
    artilleryBtnEl.classList.toggle("hidden", !showArt);
    if (showArt) {
      const cd = sel.artilleryCd || 0;
      artilleryBtnEl.disabled = cd > 0;
      artilleryBtnEl.textContent = cd > 0 ? `⏳ Artillery recharging (${cd})` : "💣 Artillery Fire";
    }
  }
  if (nukeBtnEl) {
    const showNuke = active && sel.type === "L";
    nukeBtnEl.classList.toggle("hidden", !showNuke);
    if (showNuke) {
      const cd = sel.nukeCd || 0;
      nukeBtnEl.disabled = cd > 0;
      nukeBtnEl.textContent = cd > 0 ? `⏳ Nuke reloading (${cd})` : "☢️ Launch Nuke";
    }
  }
  const isMegatron = active && (sel.type === "M" || sel.disguiseBase === "M");
  if (megatronPawnBtnEl) megatronPawnBtnEl.classList.toggle("hidden", !isMegatron || sel.type !== "M");
  if (megatronHorseBtnEl) megatronHorseBtnEl.classList.toggle("hidden", !isMegatron || sel.type !== "M");
  if (megatronReturnBtnEl) megatronReturnBtnEl.classList.toggle("hidden", !isMegatron || sel.type === "M");
}

// ---------- Megatron disguise / transform-back ----------
function doMegatronDisguise(r, c, disguiseType){
  const p = board[r] && board[r][c];
  if (!p || p.type !== "M" || p.color !== turn || !["P", "N"].includes(disguiseType)) return false;
  const oldId = p.hullId;
  if (oldId) for (let rr = 0; rr < BOARD_H; rr++) for (let cc = 0; cc < BOARD_W; cc++) {
    const q = board[rr][cc]; if (q && q.type === "X" && q.hullId === oldId) board[rr][cc] = null;
  }
  delete p.hullId;
  p.disguiseBase = "M"; p.type = disguiseType; delete p.moveAs;
  setStatus(`Megatron is disguised as a ${disguiseType === "P" ? "pawn" : "horse"}. It still requires three attackers to capture.`, false);
  invalidateHeroCache();
  finishSpecialAction(p.color, disguiseType === "P" ? "M→P" : "M→N", null, 0, { from: { r, c }, to: { r, c }, fromFootprint: [{ r, c }] });
  return true;
}
function useMegatronDisguise(disguiseType){
  if (!selectedSquare) return;
  doMegatronDisguise(selectedSquare.r, selectedSquare.c, disguiseType);
}
// Pure check: can this disguised Megatron transform back, and what would it crush?
function megatronRestoreInfo(r, c){
  const p = board[r] && board[r][c];
  if (!p || p.disguiseBase !== "M" || p.color !== turn) return { ok: false, reason: "not disguised" };
  const needed = footprintOffsets({ type: "M" }).map(([dr, dc]) => ({ r: r + dr, c: c + dc }));
  if (needed.some(x => !inBounds(x.r, x.c))) return { ok: false, reason: "footprint does not fit" };
  const occupantMap = new Map();
  for (const cell of needed) {
    if (cell.r === r && cell.c === c) continue;
    const raw = board[cell.r][cell.c];
    if (!raw) continue;
    const resolved = resolvePieceAt(board, cell.r, cell.c);
    if (resolved) occupantMap.set(resolved.r + "," + resolved.c, { r: resolved.r, c: resolved.c, piece: resolved.piece });
  }
  const occupants = [...occupantMap.values()];
  if (occupants.some(x => x.piece.type === "K")) return { ok: false, reason: "king" };
  if (occupants.some(x => isHeroPiece(x.piece))) return { ok: false, reason: "hero" }; // heroes can't be crushed
  if (occupants.some(x => x.piece.color === p.color)) return { ok: false, reason: "friendly" };
  let crushValue = 0;
  for (const x of occupants) crushValue += x.piece.disguiseBase === "M" ? (PIECE_VALUES.M || 0) : (PIECE_VALUES[x.piece.type] || 0);
  return { ok: true, occupants, crushValue };
}
function doMegatronRestore(r, c){
  const p = board[r] && board[r][c];
  if (!p) return false;
  const info = megatronRestoreInfo(r, c);
  if (!info.ok) {
    setStatus(info.reason === "hero" ? "Transformation blocked: a Star Destroyer or Megatron occupies a required square — heroes can't be crushed."
      : info.reason === "king" ? "Transformation blocked: a King occupies a required square."
      : info.reason === "friendly" ? "Transformation blocked: a friendly piece occupies a required square."
      : info.reason === "footprint does not fit" ? "Megatron cannot transform back: its full 2×2 footprint does not fit on the board."
      : "Megatron cannot transform back.", true);
    return false;
  }
  for (const x of info.occupants) {
    const victim = x.piece;
    if (victim.hullId) {
      for (let rr = 0; rr < BOARD_H; rr++) for (let cc = 0; cc < BOARD_W; cc++) {
        const q = board[rr][cc]; if (q && q.hullId === victim.hullId) board[rr][cc] = null;
      }
    } else {
      for (const row of board) for (let cc = 0; cc < row.length; cc++) if (row[cc] === victim) row[cc] = null;
    }
    if (!captured[p.color]) captured[p.color] = [];
    captured[p.color].push(victim);
  }
  p.type = "M"; delete p.disguiseBase;
  syncHulls(r, c);
  setStatus(`Megatron has transformed back${info.occupants.length ? ` and crushed ${info.occupants.length} enemy piece${info.occupants.length === 1 ? "" : "s"}` : ""}.`, true);
  invalidateHeroCache();
  finishSpecialAction(p.color, "M↺", null, info.occupants.length, { from: { r, c }, to: { r, c }, fromFootprint: footprintCells(r, c, p) });
  return true;
}
function restoreMegatron(){
  if (!selectedSquare) return;
  doMegatronRestore(selectedSquare.r, selectedSquare.c);
}

// ---------- AI special actions (same tools a human gets) ----------
function chooseBestAISpecial(aiColor){
  if (isInCheck(board, aiColor)) return null; // in check, it must answer with a move
  let bestLaser = null;
  for (let r = 0; r < BOARD_H; r++) for (let c = 0; c < BOARD_W; c++) {
    const p = board[r][c];
    if (!p || p.color !== aiColor || p.type !== "S" || (p.superlaserCd || 0) > 0) continue;
    for (const t of getSuperlaserTargets(r, c, p)) {
      const victim = resolvePieceAt(board, t.r, t.c).piece;
      const value = victim.disguiseBase === "M" ? (PIECE_VALUES.M || 0) : (PIECE_VALUES[victim.type] || 0);
      if (!bestLaser || value > bestLaser.value) bestLaser = { kind: "laser", sr: r, sc: c, tr: t.r, tc: t.c, value };
    }
  }
  // Nuke: net value = enemy pieces destroyed minus its own pieces caught in the blast.
  let bestNuke = null;
  for (let r = 0; r < BOARD_H; r++) for (let c = 0; c < BOARD_W; c++) {
    const p = board[r][c];
    if (!p || p.color !== aiColor || p.type !== "L" || (p.nukeCd || 0) > 0) continue;
    for (let rr = 0; rr < BOARD_H; rr++) for (let cc = 0; cc < BOARD_W; cc++) {
      const strike = getNukeStrike(board, r, c, rr, cc, p);
      if (!strike) continue;
      const value = strike.enemyValue - strike.friendlyValue;
      if (!bestNuke || value > bestNuke.value) bestNuke = { kind: "nuke", sr: r, sc: c, tr: rr, tc: cc, value };
    }
  }
  if (bestNuke && bestNuke.value >= 600 && !(bestLaser && bestLaser.value > bestNuke.value)) return bestNuke; // two minors / rook+pawn or better
  if (bestLaser && bestLaser.value >= 500) return bestLaser; // worth a whole turn: rook-or-better, or any hero
  let bestArtillery = null;
  for (let r = 0; r < BOARD_H; r++) for (let c = 0; c < BOARD_W; c++) {
    const p = board[r][c];
    if (!p || p.color !== aiColor || p.type !== "C" || (p.artilleryCd || 0) > 0) continue;
    for (const t of getArtilleryTargets(r, c, p)) {
      const victim = resolvePieceAt(board, t.r, t.c).piece;
      const value = victim.disguiseBase === "M" ? (PIECE_VALUES.M || 0) : (PIECE_VALUES[victim.type] || 0);
      if (!bestArtillery || value > bestArtillery.value) bestArtillery = { kind: "artillery", sr: r, sc: c, tr: t.r, tc: t.c, value };
    }
  }
  if (bestArtillery && bestArtillery.value >= 500) return bestArtillery; // rook-or-better, from anywhere
  let bestHellfire = null;
  for (let r = 0; r < BOARD_H; r++) for (let c = 0; c < BOARD_W; c++) {
    const p = board[r][c];
    if (!p || p.color !== aiColor || p.type !== "H" || (p.hellfireCd || 0) > 0) continue;
    for (const t of getHellfireTargets(r, c, p)) {
      const victim = resolvePieceAt(board, t.r, t.c).piece;
      const value = victim.disguiseBase === "M" ? (PIECE_VALUES.M || 0) : (PIECE_VALUES[victim.type] || 0);
      if (!bestHellfire || value > bestHellfire.value) bestHellfire = { kind: "hellfire", sr: r, sc: c, tr: t.r, tc: t.c, value };
    }
  }
  if (bestHellfire && bestHellfire.value >= 320) return bestHellfire; // knight/bishop-or-better, within 3 squares
  for (let r = 0; r < BOARD_H; r++) for (let c = 0; c < BOARD_W; c++) {
    const p = board[r][c];
    if (p && p.color === aiColor && p.disguiseBase === "M") {
      const info = megatronRestoreInfo(r, c);
      if (info.ok && info.crushValue >= 320) return { kind: "restore", r, c };
    }
  }
  for (let r = 0; r < BOARD_H; r++) for (let c = 0; c < BOARD_W; c++) {
    const p = board[r][c];
    if (p && p.color === aiColor && p.type === "M" && turn === aiColor && getLegalMovesForSquare(r, c).length === 0) {
      return { kind: "disguise", r, c, disguiseType: "N" }; // stuck Megatron regains knight moves
    }
  }
  return null;
}
function executeAISpecial(aiColor, spec){
  if (!spec) return false;
  if (spec.kind === "laser") return doSuperlaserFire(spec.sr, spec.sc, spec.tr, spec.tc, false);
  if (spec.kind === "hellfire") return doHellfireFire(spec.sr, spec.sc, spec.tr, spec.tc, false);
  if (spec.kind === "artillery") return doArtilleryFire(spec.sr, spec.sc, spec.tr, spec.tc, false);
  if (spec.kind === "nuke") return doNukeLaunch(spec.sr, spec.sc, spec.tr, spec.tc, true); // you get to watch it land
  if (spec.kind === "restore") return doMegatronRestore(spec.r, spec.c);
  if (spec.kind === "disguise") return doMegatronDisguise(spec.r, spec.c, spec.disguiseType);
  return false;
}

function handleSquareClick(r, c, evt) {
  // In Dev Mode, Shift+click edits/spawns. Plain clicks still MOVE normally.
  if (devMode && evt && evt.shiftKey) { handleDevClick(r,c); return; }
  if (gameOver || pendingPromotion || aiThinking) return;
  if (gameMode === "ai" && turn !== humanColor) return;
  if (gameMode === "online" && !isMyTurnOnline()) return; // not your turn — taps do nothing

  // SPECIAL-ATTACK AIMING (superlaser / Hellfire / artillery): a click on a
  // valid target fires. A click anywhere else cancels aiming — but the click
  // STILL counts as a normal click below (move, select, deselect), instead of
  // being swallowed.
  if (specialMode && selectedSquare) {
    const { r: sr, c: sc } = selectedSquare;
    const actor = board[sr] && board[sr][sc];
    let fired = false;
    if (actor) {
      if (specialMode === "superlaser" && actor.type === "S") fired = doSuperlaserFire(sr, sc, r, c, true);
      else if (specialMode === "hellfire" && actor.type === "H") fired = doHellfireFire(sr, sc, r, c, true);
      else if (specialMode === "artillery" && actor.type === "C") fired = doArtilleryFire(sr, sc, r, c, true);
      else if (specialMode === "nuke" && actor.type === "L") fired = doNukeLaunch(sr, sc, r, c, true);
    }
    if (fired) return;
    specialMode = null;
    setStatus("No valid target there. Targeting cancelled — your click still counts.", true);
    // fall through to normal click handling
  }

  // Clicking ANY square of the already-selected piece just deselects it —
  // exactly like a normal piece. This must come BEFORE the move check:
  // a ship's proxy moves also target squares inside its own footprint
  // (a short move's destination overlaps where it already sits), and
  // clicking the piece itself must not fire one of those moves.
  if (selectedSquare) {
    const selPiece = board[selectedSquare.r] && board[selectedSquare.r][selectedSquare.c];
    if (selPiece && footprintCells(selectedSquare.r, selectedSquare.c, selPiece).some(cell => cell.r === r && cell.c === c)) {
      selectedSquare = null;
      legalMovesForSelected = [];
      renderBoard();
      return;
    }
  }

  const matchingMove = legalMovesForSelected.find(m => m.to.r === r && m.to.c === c);
  if (matchingMove) {
    // A click on any square the ship's footprint WOULD cover is a proxy for
    // the real anchor move — translate it back before executing.
    const realMove = matchingMove.anchorTo ? { ...matchingMove, to: matchingMove.anchorTo } : matchingMove;
    if (realMove.isPromotion) {
      openPromotionModal(realMove);
    } else {
      finalizeMove(realMove);
    }
    return;
  }

  // Clicking ANY square a piece covers (anchor or hull) selects THAT piece.
  const resolved = resolvePieceAt(board, r, c);
  if (resolved && resolved.piece.color === turn) {
    if (selectedSquare && selectedSquare.r === resolved.r && selectedSquare.c === resolved.c) {
      selectedSquare = null; // clicking any part of the already-selected piece deselects it
      legalMovesForSelected = [];
    } else {
      selectedSquare = { r: resolved.r, c: resolved.c };
      legalMovesForSelected = getLegalMovesForSquare(resolved.r, resolved.c);
      if (resolved.piece.type === "S" || resolved.piece.type === "M" || resolved.piece.disguiseBase === "M") {
        const required = heroDurability(resolved.piece);
        const ready = getHeroAttackers(board, resolved.r, resolved.c, resolved.piece, castlingRights, enPassantTarget, Infinity);
        setStatus(`${resolved.piece.disguiseBase === "M" ? "Megatron (disguised)" : resolved.piece.type === "S" ? "Star Destroyer" : "Megatron"} defense: ${required} different enemy pieces must be able to capture it; currently ${ready}.`, false);
      }
    }
  } else {
    selectedSquare = null;
    legalMovesForSelected = [];
  }

  renderBoard();
}

function renderBoard() {
  boardEl.innerHTML = "";
  const kingInCheckPos = isInCheck(board, turn) ? findKing(board, turn) : null;
  const laserTargetSet = new Set();
  if (specialMode && selectedSquare) {
    const actor = board[selectedSquare.r] && board[selectedSquare.r][selectedSquare.c];
    if (actor && actor.type === "S" && specialMode === "superlaser") for (const t of getSuperlaserTargets(selectedSquare.r, selectedSquare.c, actor)) laserTargetSet.add(t.r + "," + t.c);
    else if (actor && actor.type === "H" && specialMode === "hellfire") for (const t of getHellfireTargets(selectedSquare.r, selectedSquare.c, actor)) laserTargetSet.add(t.r + "," + t.c);
    else if (actor && actor.type === "C" && specialMode === "artillery") for (const t of getArtilleryTargets(selectedSquare.r, selectedSquare.c, actor)) laserTargetSet.add(t.r + "," + t.c);
  }
  const nukeTargetSet = new Set();
  if (specialMode === "nuke" && selectedSquare) {
    const actor = board[selectedSquare.r] && board[selectedSquare.r][selectedSquare.c];
    if (actor && actor.type === "L") for (const t of getNukeTargets(selectedSquare.r, selectedSquare.c, actor)) nukeTargetSet.add(t.r + "," + t.c);
  }

  boardEl.style.gridTemplateColumns = `repeat(${BOARD_W}, 1fr)`;
  boardEl.style.gridTemplateRows = `repeat(${BOARD_H}, 1fr)`;
  // WHY THE BOARD STRETCHED: the wrapper was width:100% with aspect-ratio W/H,
  // so on an 8x16 board it became ~2x taller than wide and every square
  // (and every piece inside a square) got stretched tall.
  // FIX: size the wrapper from a SQUARE cell. Pick the biggest square size
  // that fits, then width = square*BOARD_W, height = square*BOARD_H.
  // A square is now always a square, on every board size.
  const maxW = (typeof window !== "undefined" && window.innerWidth && window.innerWidth < 820) ? Math.max(240, window.innerWidth - 40) : 560;
  const maxH = (typeof window !== "undefined" && window.innerHeight) ? Math.max(300, window.innerHeight - 260) : 620;
  lastSquarePx = Math.max(28, Math.floor(Math.min(maxW / BOARD_W, maxH / BOARD_H)));
  const wrapper = boardEl.parentElement;
  if (wrapper) {
    wrapper.style.width = (lastSquarePx * BOARD_W) + "px";
    wrapper.style.height = (lastSquarePx * BOARD_H) + "px";
    wrapper.style.aspectRatio = "auto";
  }
  for (let displayR = 0; displayR < BOARD_H; displayR++) {
    for (let displayC = 0; displayC < BOARD_W; displayC++) {
      const r = flipped ? BOARD_H - 1 - displayR : displayR;
      const c = flipped ? BOARD_W - 1 - displayC : displayC;

      const sq = document.createElement("div");
      const isLight = (r + c) % 2 === 0;
      sq.className = `square ${isLight ? "light" : "dark"}`;

      if (selectedSquare) {
        // The whole ship lights up, not just its anchor square.
        const selPiece = board[selectedSquare.r][selectedSquare.c];
        const selCells = selPiece ? footprintCells(selectedSquare.r, selectedSquare.c, selPiece) : [selectedSquare];
        if (selCells.some(cell => cell.r === r && cell.c === c)) sq.classList.add("selected");
      }

      if (lastMove) {
        // Highlight the whole footprint the giant piece came FROM and landed ON.
        const lmCells = [];
        if (lastMove.fromFootprint) lmCells.push(...lastMove.fromFootprint);
        else lmCells.push(lastMove.from);
        const landed = board[lastMove.to.r] && board[lastMove.to.r][lastMove.to.c];
        if (landed) lmCells.push(...footprintCells(lastMove.to.r, lastMove.to.c, landed));
        else lmCells.push(lastMove.to);
        if (lmCells.some(cell => cell.r === r && cell.c === c)) sq.classList.add("last-move");
      }

      if (kingInCheckPos && kingInCheckPos.r === r && kingInCheckPos.c === c) {
        sq.classList.add("in-check");
      }

      // Never put a move dot on the selected piece's own squares: a ship's
      // proxy moves target every square its destination footprint would
      // cover, and those overlap its current (yellow) squares on short moves.
      let legalTarget = legalMovesForSelected.find(m => m.to.r === r && m.to.c === c);
      if (legalTarget && selectedSquare) {
        const selPiece = board[selectedSquare.r] && board[selectedSquare.r][selectedSquare.c];
        if (selPiece && footprintCells(selectedSquare.r, selectedSquare.c, selPiece).some(cell => cell.r === r && cell.c === c)) legalTarget = null;
      }
      if (legalTarget) {
        sq.classList.add(legalTarget.isCapture ? "legal-capture" : "legal-move");
      }
      if (laserTargetSet.has(r + "," + c)) sq.classList.add("laser-target");
      if (nukeTargetSet.has(r + "," + c)) sq.classList.add("nuke-target");
      if (specialMode === "nuke") {
        sq.addEventListener("mouseenter", () => previewNukeZone(r, c));
        sq.addEventListener("mouseleave", clearNukePreview);
      }

      if (displayC === 0) {
        const rankLabel = document.createElement("span");
        rankLabel.className = "coord-rank";
        rankLabel.textContent = BOARD_H - r;
        sq.appendChild(rankLabel);
      }

      if (displayR === BOARD_H - 1) {
        const fileLabel = document.createElement("span");
        fileLabel.className = "coord-file";
        fileLabel.textContent = FILES[c];
        sq.appendChild(fileLabel);
      }

      // No piece is drawn inside a square any more. Squares are just the board;
      // pieces are drawn once, in the overlay layer, by renderPiecesLayer() below.
      sq.addEventListener("click", (e) => handleSquareClick(r, c, e));
      sq.addEventListener("dblclick", (e) => { if (devMode) { e.preventDefault(); handleDevClick(r, c); } });
      boardEl.appendChild(sq);
    }
  }
  renderPiecesLayer();
  updateDeployButton();
  updateSpecialButtons();
}

// Pieces live in their OWN layer on top of the board, positioned by coordinates:
// left = file * cell width, top = rank * cell height. The board grid never
// touches them, so they can never be stretched by the board.
// Multi-square ships span their whole footprint: the Star Destroyer image is
// stretched to exactly 3 cells wide x 2 cells tall; Megatron to 2x2.
function renderPiecesLayer() {
  if (!piecesLayerEl) return;
  piecesLayerEl.innerHTML = "";
  const cellW = 100 / BOARD_W, cellH = 100 / BOARD_H;
  for (let r = 0; r < BOARD_H; r++) {
    for (let c = 0; c < BOARD_W; c++) {
      const piece = board[r][c];
      if (!piece || piece.type === "X") continue; // hull squares are invisible; the anchor draws the whole ship
      const fp = CUSTOM_PIECES[piece.type] && CUSTOM_PIECES[piece.type].footprint;
      const wCells = fp ? Math.max(...fp.map(([fr, fc]) => fc)) + 1 : 1;
      const hCells = fp ? Math.max(...fp.map(([fr, fc]) => fr)) + 1 : 1;
      // When flipped, the footprint extends up/left from the anchor instead of down/right
      const dispR = flipped ? BOARD_H - r - hCells : r;
      const dispC = flipped ? BOARD_W - c - wCells : c;
      const el = document.createElement("div");
      el.className = "overlay-piece";
      el.style.left = (dispC * cellW) + "%";
      el.style.top = (dispR * cellH) + "%";
      el.style.width = (wCells * cellW) + "%";
      el.style.height = (hCells * cellH) + "%";
      if (CUSTOM_PIECES[piece.type]) {
        const img = document.createElement("img");
        img.src = CUSTOM_PIECES[piece.type].img;
        img.alt = CUSTOM_PIECES[piece.type].name;
        img.draggable = false;
        // Single-cell heroes keep their proportions (contain); multi-cell ships
        // are stretched to fill their footprint exactly (fill) — that's the point.
        img.className = fp ? "piece-stretch" : "piece-contain";
        img.style.filter = piece.color === "r" ? "drop-shadow(0 0 3px #ff4444)" : piece.color === "g" ? "drop-shadow(0 0 3px #22ff66)" : piece.color === "u" ? "drop-shadow(0 0 3px #4488ff)" : "";
        el.appendChild(img);
        // Small corner circle showing this special piece's team colour —
        // the fixed icons themselves carry no colour identification.
        // NOTE: .overlay-piece is already position:absolute, so the dot
        // positions against it. Do NOT add any rule that changes
        // .overlay-piece's position, or the whole piece layer collapses.
        const dot = document.createElement("span");
        dot.className = "team-dot";
        dot.title = TEAM_NAME[piece.color] || piece.color;
        dot.style.background = TEAM_DOT_COLOR[piece.color] || "#f5f5f5";
        const dotPx = Math.max(8, Math.floor(lastSquarePx * 0.30));
        dot.style.width = dotPx + "px";
        dot.style.height = dotPx + "px";
        el.appendChild(dot);
      } else {
        const pieceEl = document.createElement("span");
        pieceEl.className = `piece ${TEAM_CLASS[piece.color] || "white"}`;
        pieceEl.textContent = (PIECE_SYMBOLS[piece.color] && PIECE_SYMBOLS[piece.color][piece.type]) || piece.type;
        pieceEl.style.fontSize = Math.floor(lastSquarePx * 0.72) + "px";
        el.appendChild(pieceEl);
      }
      piecesLayerEl.appendChild(el);
    }
  }
}


if (typeof window !== "undefined" && window.addEventListener) {
  let _resizeT = null;
  window.addEventListener("resize", () => { clearTimeout(_resizeT); _resizeT = setTimeout(() => { if (!gameOver || true) renderBoard(); }, 120); });
}

function renderSidebar() {
  turnIndicatorEl.textContent = `${TEAM_NAME[turn] || turn}'s Turn`;
  turnIndicatorEl.classList.toggle("black-turn", turn === "b");

  const pieceOrder = { Q: 1, R: 2, B: 3, N: 4, P: 5 };
  const sortFn = (a, b) => pieceOrder[a.type] - pieceOrder[b.type];

  capturedByWhiteEl.textContent = [...(captured.w || [])]
    .sort(sortFn)
    .map(p => PIECE_SYMBOLS[p.color][p.type])
    .join("");

  capturedByBlackEl.textContent = [...(captured.b || [])]
    .sort(sortFn)
    .map(p => PIECE_SYMBOLS[p.color][p.type])
    .join("");

  moveHistoryEl.innerHTML = "";
  for (const entry of moveLog) {
    const li = document.createElement("li");
    li.textContent = `${entry.moveNumber}. ` + TEAM_ORDER.filter(t => entry[t]).map(t => `${TEAM_NAME[t]}: ${entry[t]}`).join("   ");
    moveHistoryEl.appendChild(li);
  }
  moveHistoryEl.scrollTop = moveHistoryEl.scrollHeight;
}

function renderAll() {
  renderBoard();
  renderSidebar();
}

modeSelectEl.addEventListener("change", e => {
  if (gameMode === "online") leaveOnlineRoom();
  gameMode = e.target.value;
  updateControlStates();
  initGame();
});

difficultySelectEl.addEventListener("change", e => {
  aiDepth = parseInt(e.target.value, 10);
  initGame();
});

playerColorSelectEl.addEventListener("change", e => {
  humanColor = e.target.value;
  initGame();
});

document.getElementById("flip-btn").addEventListener("click", () => {
  flipped = !flipped;
  renderBoard();
});

document.getElementById("reset-btn").addEventListener("click", () => {
  initGame();
});

if (deployBtnEl) deployBtnEl.addEventListener("click", deployHumveePawns);
if (superlaserBtnEl) superlaserBtnEl.addEventListener("click", startSuperlaserMode);
if (hellfireBtnEl) hellfireBtnEl.addEventListener("click", startHellfireMode);
if (artilleryBtnEl) artilleryBtnEl.addEventListener("click", startArtilleryMode);
if (nukeBtnEl) nukeBtnEl.addEventListener("click", startNukeMode);
if (megatronPawnBtnEl) megatronPawnBtnEl.addEventListener("click", ()=>useMegatronDisguise("P"));
if (megatronHorseBtnEl) megatronHorseBtnEl.addEventListener("click", ()=>useMegatronDisguise("N"));
if (megatronReturnBtnEl) megatronReturnBtnEl.addEventListener("click", restoreMegatron);


// ==========================================
// ONLINE MULTIPLAYER — PURE PeerJS
// ===========================================
// Rooms run through PeerJS's free public broker (0.peerjs.com). The host's
// peer ID IS the room code, so an invite link is just ?room=<code>. No
// Direct codes, no Firebase, no other server.
// After EVERY state change (move, special attack, Dev edit, New Game) the
// player who acted sends a FULL board snapshot; the other side just applies
// it. That keeps both boards identical no matter what happened — including
// Dev Mode edits — without a separate message type per action.
//
// Why the old PeerJS version stalled, and what this one does about it:
//  * The host's code was shown BEFORE the room was registered, so a guest
//    who joined fast knocked on a room that didn't exist yet and hung on
//    "Joining room…" forever. The code + Copy Invite Link stay disabled
//    until the room is actually live, and the status says to wait for it.
//  * A join that made no progress just sat there. Every stage now has a
//    watchdog: no broker answer in 9s -> retry; no host handshake in 12s ->
//    retry; up to 4 attempts with backoff, each reporting its stage.
//  * "Host isn't answering" / "host cannot see anything to accept": there
//    is NOTHING for the host to accept — the handshake is automatic. The
//    status now says that outright, so nobody waits for a prompt that
//    never comes.
//  * No TURN servers were configured, so two devices on different networks
//    (home WiFi vs mobile data, strict NAT, school/work WiFi) often could
//    never reach each other. STUN + TURN are now configured; the relay is
//    only a fallback — a direct path still wins when it works.
//  * A dropped peer connection killed the game silently. A ping/pong
//    heartbeat reports a vanished opponent, and a disconnected broker
//    peer auto-reconnects.
//  * If the PeerJS script itself failed to load (blocked CDN), every button
//    just said "check your internet". It now tries a second CDN before
//    giving up.
//  * Opening the downloaded file (file://) breaks the library load + copy
//    with no explanation. The panel now says to open the GitHub Pages link.
const ONLINE_ICE_SERVERS = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
  { urls: "stun:stun.cloudflare.com:3478" },
  { urls: "stun:stun.relay.metered.ca:80" },
  { urls: "turn:openrelay.metered.ca:80", username: "openrelayproject", credential: "openrelayproject" },
  { urls: "turn:openrelay.metered.ca:443", username: "openrelayproject", credential: "openrelayproject" },
  { urls: "turn:openrelay.metered.ca:443?transport=tcp", username: "openrelayproject", credential: "openrelayproject" },
  // TLS TURN: Opera's built-in VPN / ad-blocker + many school/work firewalls
  // block UDP and plain-TCP TURN, but TLS on 443 usually passes (looks like HTTPS).
  { urls: "turns:openrelay.metered.ca:443?transport=tcp", username: "openrelayproject", credential: "openrelayproject" },
  { urls: "turn:openrelay.metered.ca:80?transport=tcp", username: "openrelayproject", credential: "openrelayproject" },
  { urls: "turn:relay1.expressturn.com:3478", username: "ef8J4R8G2X6K3Q9M", credential: "ef8J4R8G2X6K3Q9M" },
];
// Opera (OPR in UA) + Firefox/Safari schedule DataChannel 'open' differently from
// Chrome: the channel can already be open when our listener is attached.
function isOperaLike(){ try { return /OPR\/|Opera/.test(navigator.userAgent||""); } catch(e){ return false; } }
function onlineBrowserHint(){
  if (isOperaLike()) return " Opera detected: if this keeps failing, turn off Opera's built-in VPN and ad-blocker / tracker protection for this site (they block the room server + TURN), then tap Join again.";
  return "";
}
function onlinePeerOptions(relayOnly){
  return { host: "0.peerjs.com", port: 443, path: "/", secure: true, debug: 0,
    config: { iceServers: ONLINE_ICE_SERVERS, sdpSemantics: "unified-plan",
      // Last-resort attempts force traffic through TURN (relay) instead of
      // trying a direct UDP path Opera's VPN / strict NATs silently drop.
      ...(relayOnly ? { iceTransportPolicy: "relay" } : {}) } };
}
let onlinePeer = null, onlineConn = null;
let onlineConnected = false, onlineIsHost = false;
let myColor = "w"; // host plays White, guest plays Black
let onlineRoomCode = "";
let applyingRemoteSync = false;
// True once the host's room code is actually registered on the broker.
// The code is NOT shareable before this — sending it early was one way a
// join could stall, because the guest knocked on a room that didn't exist.
let onlineRoomLive = false;
let onlineJoinAttempts = 0, onlineJoinTimer = null, onlinePeerGen = 0;
let onlineHostAttempts = 0;
let onlineHeartbeat = null, onlineLastPong = 0;
let peerJsLoadPromise = null;
// The PeerJS library is loaded by a <script> tag in index.html. If that CDN
// was blocked, try a second one before giving up.
function ensurePeerJs(){
  if (typeof Peer !== "undefined") return Promise.resolve(true);
  if (peerJsLoadPromise) return peerJsLoadPromise;
  peerJsLoadPromise = new Promise((resolve) => {
    try {
      const s = document.createElement("script");
      const urls = ["https://cdn.jsdelivr.net/npm/peerjs@1.5.4/dist/peerjs.min.js",
        "https://cdnjs.cloudflare.com/ajax/libs/peerjs/1.5.4/peerjs.min.js",
        "https://unpkg.com/peerjs@1.5.4/dist/peerjs.min.js"];
      let i = 0;
      const tryNext = () => { if (i < urls.length) { const t = document.createElement("script"); t.src = urls[i++]; t.onload = () => finish(true); t.onerror = tryNext; (document.head || document.body).appendChild(t); } else finish(false); };
      tryNext(); return; // skip the single-script block below
      s.src = urls[0];
      let done = false;
      const finish = (ok) => { if (!done) { done = true; resolve(ok && typeof Peer !== "undefined"); } };
      s.onload = () => finish(true);
      s.onerror = () => finish(false);
      (document.head || document.body).appendChild(s);
      setTimeout(() => finish(false), 8000);
    } catch (e) { resolve(false); }
  });
  return peerJsLoadPromise;
}
function generateRoomCode(){
  const chars = "abcdefghjkmnpqrstuvwxyz23456789";
  let code = "rook-";
  for (let i = 0; i < 4; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return code;
}
function getInviteLink(code){
  try {
    let base = (typeof location !== "undefined" && location.origin && location.origin !== "null")
      ? location.origin + location.pathname : "";
    // GitHub Pages serves the game from a subpath (…/ultimate-chess/) and
    // the URL may end in index.html or have no trailing slash. Normalize so
    // the invite link always points at the folder with the room code attached.
    if (base.endsWith("index.html")) base = base.slice(0, -"index.html".length);
    if (base && !base.endsWith("/")) base += "/";
    return base ? base + "?room=" + code : "?room=" + code;
  } catch (e) { return "?room=" + code; }
}
// Whose turn is it, online? White = host, Black = guest. Red / Green / Blue
// (Dev Mode teams) are played by the host.
function isMyTurnOnline(){
  if (gameMode !== "online") return true;
  if (turn === "w") return myColor === "w";
  if (turn === "b") return myColor === "b";
  return onlineIsHost;
}
function setOnlineStatus(text){
  const el = document.getElementById("online-status");
  if (el) el.textContent = text;
}
function setOnlineDiagnostics(text){
  const el = document.getElementById("online-diagnostics");
  if (el) el.textContent = text || "";
}
function updateOnlineUI(){
  const youAre = document.getElementById("online-you-are");
  if (youAre) youAre.textContent = gameMode === "online" ? `You are ${myColor === "w" ? "White" : "Black"}${onlineIsHost ? " (host)" : ""}` : "";
  const roomInfo = document.getElementById("online-room-info");
  // Show the room code + Copy Invite Link as soon as a room EXISTS — the
  // host needs the link BEFORE anyone has joined, not after.
  if (roomInfo) roomInfo.classList.toggle("hidden", !(gameMode === "online" && onlineRoomCode));
  const codeEl = document.getElementById("room-code-display");
  // Host: show "…" until the room is actually registered — the code isn't
  // usable before then, and sharing it early just produces a stalled join.
  if (codeEl) codeEl.textContent = (onlineIsHost && !onlineRoomLive && gameMode === "online") ? "…" : (onlineRoomCode || "");
  const copyBtn = document.getElementById("copy-invite-btn");
  if (copyBtn) copyBtn.disabled = gameMode === "online" && onlineIsHost && !onlineRoomLive;
  // Only lock the buttons once actually connected — a guest whose join is
  // still pending (or failed) must be able to tap Join Room again to retry.
  const createBtn = document.getElementById("create-room-btn");
  if (createBtn) createBtn.disabled = onlineConnected;
  const joinBtn = document.getElementById("join-room-btn");
  if (joinBtn) joinBtn.disabled = onlineConnected;
  if (modeSelectEl) modeSelectEl.disabled = onlineConnected;
}
function buildOnlineSync(){
  return {
    kind: "sync",
    BOARD_W, BOARD_H, board, turn, castlingRights, enPassantTarget,
    halfMoveClock, fullMoveNumber, moveLog, captured, positionHistory,
    gameOver, lastMove,
    statusText: statusEl ? statusEl.textContent : "",
    statusAlert: statusEl ? statusEl.classList.contains("alert") : false
  };
}
function sendOnlineSync(){
  if (gameMode !== "online" || !onlineConnected || !onlineConn || applyingRemoteSync) return;
  try { onlineConn.send(buildOnlineSync()); } catch (e) { /* a dropped packet must never break the game */ }
}
function applyOnlineSync(msg){
  if (!msg || msg.kind !== "sync") return;
  applyingRemoteSync = true;
  try {
    // Only adopt the sender's board size if it actually matches their board
    // array — a mismatched snapshot must never crash rendering.
    if (msg.board && msg.board.length === msg.BOARD_H && msg.board.every(row => row && row.length === msg.BOARD_W)) {
      BOARD_W = msg.BOARD_W; BOARD_H = msg.BOARD_H;
    }
    board = msg.board; turn = msg.turn;
    castlingRights = msg.castlingRights; enPassantTarget = msg.enPassantTarget;
    halfMoveClock = msg.halfMoveClock; fullMoveNumber = msg.fullMoveNumber;
    moveLog = msg.moveLog; captured = msg.captured; positionHistory = msg.positionHistory || {};
    gameOver = !!msg.gameOver; lastMove = msg.lastMove || null;
    selectedSquare = null; legalMovesForSelected = []; specialMode = null;
    pendingPromotion = null;
    if (promoModalEl) promoModalEl.classList.add("hidden");
    invalidateHeroCache();
    renderAll();
    setStatus(msg.statusText || "", !!msg.statusAlert);
  } finally { applyingRemoteSync = false; }
}
function clearOnlineJoinTimer(){ if (onlineJoinTimer !== null) { clearTimeout(onlineJoinTimer); onlineJoinTimer = null; } }
function startOnlineHeartbeat(){
  stopOnlineHeartbeat();
  onlineLastPong = Date.now();
  onlineHeartbeat = setInterval(() => {
    if (!onlineConnected || !onlineConn) return;
    try { onlineConn.send({ kind: "ping" }); } catch (e) {}
    if (Date.now() - onlineLastPong > 20000) {
      stopOnlineHeartbeat();
      setOnlineStatus("Connection to your opponent seems lost — they may have closed the tab.");
    }
  }, 5000);
}
function stopOnlineHeartbeat(){ if (onlineHeartbeat !== null) { clearInterval(onlineHeartbeat); onlineHeartbeat = null; } }
function markOnlineConnected(conn){
  if (conn && onlineConn && onlineConn !== conn) return;
  if (onlineConnected) return;
  clearOnlineJoinTimer();
  onlineConnected = true;
  setOnlineStatus(onlineIsHost ? "Opponent connected — White to move." : "Connected to host — waiting for the board…");
  updateOnlineUI();
  startOnlineHeartbeat();
  if (onlineIsHost) sendOnlineSync();
  else { try { conn.send({ kind: "hello" }); } catch (e) {} }
}
function setupOnlineConn(conn){
  // POISONING FIX: a retrying guest (Opera) opens N connections to the host.
  // The old code let ANY of them fire close/data and wipe the host's state,
  // so a stale retry closing AFTER a good Edge connection arrived killed
  // that good connection and left the room un-joinable until reload.
  // Now: only the CURRENT connection may change state. Stale ones are ignored.
  if (onlineConn && onlineConn !== conn) {
    if (onlineConnected && onlineConn.open) { try { conn.close(); } catch (e) {} return; } // duplicate after we are already connected
    try { onlineConn.close(); } catch (e) {} // superseded pending connection: drop it quietly
  }
  onlineConn = conn;
  if (conn.open) { queueMicrotask(() => { if (onlineConn === conn) markOnlineConnected(conn); }); }
  conn.on("open", () => { if (onlineConn === conn) markOnlineConnected(conn); });
  conn.on("data", (msg) => {
    if (!msg || onlineConn !== conn) return;
    if (!onlineConnected) markOnlineConnected(conn);
    if (msg.kind === "ping") { try { conn.send({ kind: "pong" }); } catch (e) {} return; }
    if (msg.kind === "pong") { onlineLastPong = Date.now(); return; }
    if (msg.kind === "sync") {
      applyOnlineSync(msg);
      setOnlineStatus(isMyTurnOnline() ? "Your turn." : "Opponent's turn.");
    } else if (msg.kind === "hello" && onlineIsHost) sendOnlineSync();
  });
  conn.on("close", () => {
    if (onlineConn !== conn) return; // STALE retry closing — must NOT kill the live connection / room
    stopOnlineHeartbeat();
    onlineConnected = false;
    onlineConn = null;
    // Host room stays LIVE: a failed joiner must never break the room for
    // the next joiner. Only the state resets to "waiting".
    if (onlineIsHost && onlineRoomLive) {
      setOnlineStatus(`Room ${onlineRoomCode} is live — waiting for your friend to join.`);
      setOnlineDiagnostics("A join attempt dropped — room is still live, your friend can try again.");
    } else {
      setOnlineStatus("Opponent left the room.");
    }
    updateOnlineUI();
  });
  conn.on("iceStateChanged", (state) => {
    if (onlineConn !== conn) return;
    setOnlineDiagnostics("Connection state: " + state);
    if (state === "disconnected" && !onlineConnected) setOnlineStatus("Connection wobbled — holding on…");
    else if (state === "failed") setOnlineStatus("Connection failed — one of you may be behind a strict firewall. Ask the host to tap Create Room again for a fresh room code.");
  });
  if (conn.on) conn.on("error", () => {});
}
async function createOnlineRoom(){
  const libOk = await ensurePeerJs();
  if (!libOk) { setOnlineStatus("Could not load the connection library — check your internet and reload the page."); return; }
  leaveOnlineRoom(true);
  gameMode = "online"; onlineIsHost = true; myColor = "w";
  onlineRoomCode = generateRoomCode();
  onlineRoomLive = false;
  onlineHostAttempts = 0;
  initGame(); // Create Room starts a fresh game
  setOnlineStatus("Creating room — wait for “Room is live” before sending the link.");
  updateOnlineUI();
  onlinePeerGen++;
  const gen = onlinePeerGen;
  try {
    onlinePeer = new Peer(onlineRoomCode, onlinePeerOptions());
    onlinePeer.on("open", () => {
      if (onlinePeerGen !== gen) return; // stale peer from an earlier attempt
      onlineRoomLive = true;
      setOnlineStatus(`Room ${onlineRoomCode} is live — nothing to accept, just keep this tab open in the foreground. Your friend's game starts automatically when they join.`);
      setOnlineDiagnostics("Room live — waiting for your friend to join." + (isOperaLike() ? " Opera: disable its VPN / ad-blocker for this site if your friend can't join." : ""));
      updateOnlineUI();
    });
    onlinePeer.on("connection", (conn) => {
      if (onlinePeerGen !== gen) return;
      setupOnlineConn(conn);
    });
    onlinePeer.on("disconnected", () => {
      if (onlinePeerGen !== gen) return;
      onlineRoomLive = false;
      setOnlineStatus("Lost the connection to the room server — reconnecting…");
      setOnlineDiagnostics("Reconnecting to the room server…");
      try { onlinePeer.reconnect(); } catch (e) {}
      updateOnlineUI();
    });
    onlinePeer.on("close", () => {
      if (onlinePeerGen !== gen) return;
      onlineRoomLive = false;
      updateOnlineUI();
    });
    onlinePeer.on("error", (err) => {
      if (onlinePeerGen !== gen) return;
      onlineRoomLive = false;
      if (err && err.type === "unavailable-id") {
        // That room code is taken — auto-regenerate once instead of
        // making the host tap Create Room again.
        if (onlineHostAttempts < 1) {
          onlineHostAttempts++;
          setOnlineStatus("That room code was taken — making a fresh one…");
          setTimeout(() => createOnlineRoom(), 800);
        } else setOnlineStatus("That room code is taken — try Create Room again.");
      }
      else if (err && (err.type === "network" || err.type === "server-error" || err.type === "ssl-unavailable")) setOnlineStatus("Room server trouble — tap Create Room again for a fresh room code.");
      else setOnlineStatus("Connection error — check your internet and try again.");
      updateOnlineUI();
    });
  } catch (e) { setOnlineStatus("Could not create a room — check your internet and try again."); }
}
// Join attempts: the handshake can hang silently (blocked network, sleeping
// tab, broker hiccup) — so a join that makes no progress for a while is
// retried automatically, up to 4 times, instead of sitting on
// "Joining room…" forever. Every stage reports itself in the status line.
function scheduleJoinRetry(code){
  clearOnlineJoinTimer();
  if (onlineJoinAttempts >= 4) {
    setOnlineStatus("Couldn't reach that room after 4 tries — ask the host to tap Create Room again for a fresh room code, or check the code. The old room may have expired, and the host needs to keep that tab open in the foreground." + onlineBrowserHint());
    setOnlineDiagnostics("");
    updateOnlineUI();
    return;
  }
  setOnlineStatus("Still no answer — retrying…");
  onlineJoinTimer = setTimeout(() => { attemptJoin(code); }, 1200 * onlineJoinAttempts);
}
function attemptJoin(code){
  // Clean up the previous attempt's Peer (its connection was already closed
  // on timeout, so destroying it now cannot poison the host — the stale-conn
  // guard in setupOnlineConn ignores it anyway). Without this, retries leak
  // a live Peer per attempt.
  try { if (onlinePeer && !onlineConnected) onlinePeer.destroy(); } catch (e) {}
  onlinePeer = null;
  onlineJoinAttempts++;
  clearOnlineJoinTimer();
  setOnlineStatus(`Joining room ${code}… (attempt ${onlineJoinAttempts}/4)`);
  setOnlineDiagnostics("Contacting the room server…");
  updateOnlineUI();
  onlineJoinTimer = setTimeout(() => {
    if (onlineConnected) return;
    setOnlineStatus("The room server isn't answering — retrying…");
    try { if (onlineConn) onlineConn.close(); } catch (e) {}
    scheduleJoinRetry(code);
  }, 9000);
  onlinePeerGen++;
  const gen = onlinePeerGen;
  try {
    // Attempts 1-2: direct + TURN. Attempts 3-4: TURN-relay only — this is
    // what gets through Opera VPN / symmetric NATs that drop direct UDP.
    const relayOnly = onlineJoinAttempts >= 3 || isOperaLike();
    if (relayOnly) setOnlineDiagnostics("Direct path blocked — retrying through the relay (slower, but gets through VPNs/firewalls)…");
    onlinePeer = new Peer(onlinePeerOptions(relayOnly));
    const thisPeer = onlinePeer;
    onlinePeer.on("open", () => {
      if (onlinePeer !== thisPeer || onlinePeerGen !== gen) return; // stale peer
      setOnlineStatus("Found the room — waiting for the host's device to answer. The host doesn't tap anything — they just keep their tab open.");
      setOnlineDiagnostics("Room found — waiting for the host's device to answer.");
      // If the host never answers the handshake, retry instead of hanging.
      // A relayed handshake can take a few seconds longer than a direct one.
      clearOnlineJoinTimer();
      onlineJoinTimer = setTimeout(() => {
        if (onlineConnected) return;
        setOnlineStatus("The host isn't answering — retrying…");
        try { if (onlineConn) onlineConn.close(); } catch (e) {}
        // NOTE: do NOT destroy the peer here — that used to fire 'close' on
        // the host for a stale connection and poison the room.
        scheduleJoinRetry(code);
      }, 15000); // relay handshakes (Opera VPN) legitimately take longer
      try {
        const conn = onlinePeer.connect(code, { reliable: true });
        setupOnlineConn(conn);
      } catch (e) { scheduleJoinRetry(code); }
    });
    onlinePeer.on("error", (err) => {
      if (onlineConnected || onlinePeer !== thisPeer || onlinePeerGen !== gen) return;
      if (err && err.type === "peer-unavailable") {
        setOnlineStatus("No room with that code yet — retrying in case the host just made it…");
        setOnlineDiagnostics("No room with that code yet.");
        try { if (onlinePeer) onlinePeer.destroy(); } catch (e) {}
        onlinePeer = null;
        scheduleJoinRetry(code);
      } else if (err && (err.type === "network" || err.type === "server-error" || err.type === "ssl-unavailable")) {
        setOnlineStatus("Room server trouble — retrying…");
        try { if (onlinePeer) onlinePeer.destroy(); } catch (e) {}
        onlinePeer = null;
        scheduleJoinRetry(code);
      } else {
        setOnlineStatus("Connection error — check your internet and tap Join Room again.");
        clearOnlineJoinTimer();
        updateOnlineUI();
      }
    });
    onlinePeer.on("disconnected", () => {
      if (onlinePeer !== thisPeer) return;
      try { onlinePeer.reconnect(); } catch (e) {}
    });
  } catch (e) {
    setOnlineStatus("Could not join — check your internet and try again.");
    clearOnlineJoinTimer();
  }
}
async function joinOnlineRoom(code){
  code = (code || "").trim().toLowerCase();
  if (!code) { setOnlineStatus("Enter a room code first."); return; }
  const libOk = await ensurePeerJs();
  if (!libOk) { setOnlineStatus("Could not load the connection library — check your internet and reload the page."); return; }
  leaveOnlineRoom(true);
  gameMode = "online"; onlineIsHost = false; myColor = "b";
  onlineRoomCode = code;
  onlineJoinAttempts = 0;
  attemptJoin(code);
}
function leaveOnlineRoom(silent){
  clearOnlineJoinTimer();
  stopOnlineHeartbeat();
  onlineRoomLive = false;
  try { if (onlineConn) onlineConn.close(); } catch (e) {}
  try { if (onlinePeer) onlinePeer.destroy(); } catch (e) {}
  onlineConn = null; onlinePeer = null; onlineConnected = false;
  const wasOnline = gameMode === "online";
  if (wasOnline) gameMode = "pvp";
  onlineRoomCode = "";
  if (!silent) { setOnlineStatus("Left the room."); initGame(); }
  updateOnlineUI();
}
function copyTextWithFallback(text, doneMsg){
  const done = () => setOnlineStatus(doneMsg);
  const fallback = () => {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      (document.body || document.documentElement).appendChild(ta);
      if (ta.select) ta.select();
      if (typeof document !== "undefined" && document.execCommand && document.execCommand("copy")) { ta.remove(); done(); return; }
      ta.remove();
    } catch (e) {}
    setOnlineStatus("Copy this link: " + text);
  };
  if (typeof navigator !== "undefined" && navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(done).catch(fallback);
  } else fallback();
}
function copyInviteLink(){
  const link = getInviteLink(onlineRoomCode);
  copyTextWithFallback(link, "Invite link copied — send it to your friend.");
}
// Local / client barriers, checked up front so the user isn't left guessing:
// file:// breaks the library load + copy, non-HTTPS breaks clipboard.
function peerEnvironmentCheck(){
  const el = document.getElementById("online-env-warning");
  if (!el) return;
  const issues = [];
  try {
    if (typeof location !== "undefined") {
      if (location.protocol === "file:") issues.push("You're opening the downloaded file (file://). The connection library and copy buttons won't work from a downloaded file — open the GitHub Pages link (https://…) instead.");
      else if (location.protocol !== "https:" && location.hostname !== "localhost" && location.hostname !== "127.0.0.1") issues.push("This page isn't on HTTPS — copy buttons may not work. Use the GitHub Pages link.");
    }
  } catch (e) {}
  if (typeof navigator !== "undefined" && !(navigator.clipboard && navigator.clipboard.writeText)) issues.push("Automatic copy isn't available here — copy the link from the status line instead.");
  if (issues.length) { el.textContent = issues.join(" "); el.classList.remove("hidden"); }
  else el.classList.add("hidden");
}
// Wire the panel + auto-join from an invite link (?room=...)
(function initOnlineUI(){
  const createBtn = document.getElementById("create-room-btn");
  if (createBtn) createBtn.addEventListener("click", createOnlineRoom);
  const joinBtn = document.getElementById("join-room-btn");
  if (joinBtn) joinBtn.addEventListener("click", () => joinOnlineRoom(document.getElementById("join-code-input").value));
  const codeInput = document.getElementById("join-code-input");
  if (codeInput) codeInput.addEventListener("keydown", (e) => { if (e.key === "Enter") joinOnlineRoom(codeInput.value); });
  const copyBtn = document.getElementById("copy-invite-btn");
  if (copyBtn) copyBtn.addEventListener("click", copyInviteLink);
  const leaveBtn = document.getElementById("leave-room-btn");
  if (leaveBtn) leaveBtn.addEventListener("click", () => leaveOnlineRoom(false));
  peerEnvironmentCheck();
  updateOnlineUI();
  try {
    const hash = typeof location !== "undefined" ? (location.hash || "") : "";
    if (hash.indexOf("#offer=") === 0) {
      setOnlineStatus("That invite link is from the old Direct-code system and won't work anymore — ask the host to tap Create Room and send you the new invite link.");
      return;
    }
    const params = new URLSearchParams(typeof location !== "undefined" ? location.search : "");
    const room = params.get("room");
    if (room) {
      if (codeInput) codeInput.value = room;
      setOnlineStatus("Invite link detected — joining room " + room + "…");
      setTimeout(() => joinOnlineRoom(room), 350);
    }
  } catch (e) {}
})();

// ===== DEVELOPER MODE =====
function fillTypeSelect(sel, includeEmpty){
  sel.innerHTML="";
  if(includeEmpty) sel.appendChild(new Option("Normal (its own type)",""));
  for(const t of ["P","N","B","R","Q","K"]) sel.appendChild(new Option({P:"Pawn ♟",N:"Knight ♞",B:"Bishop ♝",R:"Rook ♜",Q:"Queen ♛",K:"King ♚"}[t], t));
  // Dev-only heroes (only via Dev Mode)
  for(const t of ["C","H","S","V","J","M","L"]) sel.appendChild(new Option({C:"Cannon 💣 (Dev)",H:"Helicopter 🚁 (Dev)",S:"Star Destroyer 🛸 (Dev, 3x2)",V:"Humvee 🚙 (Dev)",J:"Julius Caesar 👑 (Dev)",M:"Megatron 🤖 (Dev, 2x2)",L:"The Dictator ☢️ (Dev)"}[t], t));
}
// Multi-square ships: (re)build the invisible hull pieces around an anchor
function syncHulls(r, c){
  const p = board[r][c]; if(!p) return;
  const oldId = p.hullId;
  if (oldId) for (let rr=0; rr<BOARD_H; rr++) for (let cc=0; cc<BOARD_W; cc++) {
    const q = board[rr][cc];
    if (q && q.type === "X" && q.hullId === oldId) board[rr][cc] = null;
  }
  delete p.hullId;
  const fp = CUSTOM_PIECES[p.type] && CUSTOM_PIECES[p.type].footprint;
  if (!fp) return;
  p.hullId = "hull-" + Math.random().toString(36).slice(2, 9);
  for (const [dr, dc] of fp) {
    if (!dr && !dc) continue;
    const nr = r + dr, nc = c + dc;
    if (inBounds(nr, nc) && !board[nr][nc]) board[nr][nc] = { color: p.color, type: "X", hullId: p.hullId };
  }
}
function setBoardSize(w, h){
  BOARD_W = w; BOARD_H = h;
  initGame();
  setStatus(`Board: ${w}x${h} (${w*h} squares). Standard setup, pieces at each end.`, false);
}
function openDevEdit(r,c){
  const p=board[r][c]; if(!p) return;
  devEditing={r,c};
  document.getElementById("dev-modal-title").textContent="Edit Piece";
  document.getElementById("dev-modal-subtitle").textContent=`${TEAM_NAME[p.color]||p.color} ${CUSTOM_PIECES[p.type]?CUSTOM_PIECES[p.type].name:p.type} on ${coordToAlgebraic(r,c)}${p.moveAs?` — currently moves like ${p.moveAs}`:""}`;
  document.getElementById("dev-preview").textContent=CUSTOM_PIECES[p.type]?CUSTOM_PIECES[p.type].name:PIECE_SYMBOLS[p.color][p.type];
  fillTypeSelect(document.getElementById("dev-type-select"), false);
  document.getElementById("dev-type-select").value=p.type;
  document.getElementById("dev-color-select").value=p.color;
  const ms=document.getElementById("dev-move-select"); ms.value=p.moveAs||"";
  devModal.classList.remove("hidden");
}
function openDevSpawn(r,c){
  devSpawning={r,c};
  document.getElementById("dev-spawn-subtitle").textContent=`Spawn on ${coordToAlgebraic(r,c)}`;
  fillTypeSelect(document.getElementById("dev-spawn-type"), false);
  document.getElementById("dev-spawn-type").value="Q";
  document.getElementById("dev-spawn-color").value=turn;
  document.getElementById("dev-spawn-move").value="";
  devSpawnModal.classList.remove("hidden");
}
function closeDevModals(){ devEditing=null; devSpawning=null; devModal.classList.add("hidden"); devSpawnModal.classList.add("hidden"); }
function handleDevClick(r,c){
  const resolved = resolvePieceAt(board, r, c);
  if (resolved) openDevEdit(resolved.r, resolved.c); // a hull square edits the whole ship
  else openDevSpawn(r, c);
}
function refreshAfterDevEdit(){
  selectedSquare=null; legalMovesForSelected=[]; specialMode=null; gameOver=false; pendingPromotion=null;
  invalidateHeroCache(); // Dev edits mutate the board in place — cached attacker counts are stale
  // If a king was deleted, don't crash check logic (findKing returns null -> isInCheck false)
  recordPosition(); renderAll(); updateDevStatus();
  sendOnlineSync(); // online: EVERY Dev Mode edit syncs to the other player
}
function updateDevStatus(){
  if(devMode) setStatus("DEV MODE ON: Play normally. Double-click / Shift+click a piece to edit it, or an empty square to spawn..", false);
}
devBtn.addEventListener("click", ()=>{
  if(devMode){ devMode=false; devBtn.classList.remove("dev-active"); devBtn.textContent="🛠️ Dev"; devBar.classList.add("hidden"); closeDevModals(); renderAll(); setStatus(`${turn==="w"?"White":"Black"} to move.`, false); return; }
  const pw=prompt("Enter Developer Mode password:");
  if(pw===null) return;
  if(pw!==DEV_PASSWORD){ alert("Wrong password."); return; }
  devMode=true; devBtn.classList.add("dev-active"); devBtn.textContent="🛠️ Dev ON"; devBar.classList.remove("hidden");
  selectedSquare=null; legalMovesForSelected=[]; renderAll(); updateDevStatus();
});
function randomizeSide(color){
  // Weighted pool: Queen & Rook movements are RARE. Pawn/Knight/Bishop are common.
  const weights={P:3, N:3, K:2, B:2, R:1, Q:1}; // P/N common, K/B semi-rare, R/Q rare
  let changed=0;
  for(let r=0;r<BOARD_H;r++) for(let c=0;c<BOARD_W;c++){
    const p=board[r][c]; if(!p||p.color!==color||p.type==="X"||CUSTOM_PIECES[p.type]) continue;
    const options=Object.keys(weights).filter(x=>x!==p.type);
    const total=options.reduce((sum,x)=>sum+weights[x],0);
    let roll=Math.random()*total;
    let picked=options[options.length-1];
    for(const x of options){ roll-=weights[x]; if(roll<=0){ picked=x; break; } }
    p.moveAs=picked;
    changed++;
  }
  return changed;
}
function randomizeAndRefresh(label, colors){
  closeDevModals();
  let total=0; for(const col of colors) total+=randomizeSide(col);
  refreshAfterDevEdit();
  setStatus(`🎲 ${label}: ${total} pieces got a random new movement. No icons — good luck figuring out which is which.`, false);
}
document.getElementById("dev-random-mine-btn").addEventListener("click", ()=>{
  const mine = gameMode==="ai" ? humanColor : "w";
  randomizeAndRefresh(mine==="w"?"Randomized YOUR (White) side":"Randomized YOUR (Black) side", [mine]);
});
document.getElementById("dev-random-enemy-btn").addEventListener("click", ()=>{
  const mine = gameMode==="ai" ? humanColor : "w";
  const enemy = mine==="w" ? "b" : "w";
  randomizeAndRefresh(enemy==="w"?"Randomized ENEMY (White) side":"Randomized ENEMY (Black) side", [enemy]);
});
document.getElementById("dev-random-both-btn").addEventListener("click", ()=>{
  randomizeAndRefresh("Randomized BOTH sides", ["w","b"]);
});
document.getElementById("dev-board-64-btn").addEventListener("click", ()=>setBoardSize(8, 8));
document.getElementById("dev-board-128-btn").addEventListener("click", ()=>setBoardSize(8, 16));
document.getElementById("dev-board-256-btn").addEventListener("click", ()=>setBoardSize(16, 16));
document.getElementById("dev-exit-btn").addEventListener("click", ()=>devBtn.click());
document.getElementById("dev-reset-moves-btn").addEventListener("click", ()=>{
  for(let r=0;r<BOARD_H;r++) for(let c=0;c<BOARD_W;c++) if(board[r][c]) delete board[r][c].moveAs;
  refreshAfterDevEdit(); setStatus("All custom moves reset.", false);
});
document.getElementById("dev-clear-btn").addEventListener("click", ()=>{
  if(!confirm("Clear ALL pieces from the board?")) return;
  board=Array.from({length:BOARD_H},()=>Array(BOARD_W).fill(null)); refreshAfterDevEdit();
});
document.getElementById("dev-cancel-btn").addEventListener("click", closeDevModals);
document.getElementById("dev-spawn-cancel-btn").addEventListener("click", closeDevModals);
document.getElementById("dev-delete-btn").addEventListener("click", ()=>{
  if(!devEditing) return;
  { const del=board[devEditing.r][devEditing.c]; const hid=del&&del.hullId; board[devEditing.r][devEditing.c]=null; if(hid) for(let rr=0;rr<BOARD_H;rr++) for(let cc=0;cc<BOARD_W;cc++){ const q=board[rr][cc]; if(q&&q.hullId===hid) board[rr][cc]=null; } }
  closeDevModals(); refreshAfterDevEdit(); setStatus("Piece deleted.", false);
});
document.getElementById("dev-save-btn").addEventListener("click", ()=>{
  if(!devEditing) return;
  const {r,c}=devEditing; const p=board[r][c]; if(!p) return;
  const newType=document.getElementById("dev-type-select").value;
  if (!footprintFitsAt(r, c, { type: newType })) { setStatus(`Not enough room: a ${CUSTOM_PIECES[newType] ? CUSTOM_PIECES[newType].name : newType} needs its whole footprint on the board — pick a square further from the edge.`, false); return; }
  if (!footprintClearForPlace(board, r, c, { type: newType, hullId: p.hullId })) { setStatus(`Not enough room: a ${CUSTOM_PIECES[newType] ? CUSTOM_PIECES[newType].name : newType} needs its whole footprint clear — another piece is in the way.`, false); return; }
  p.type=newType;
  p.color=document.getElementById("dev-color-select").value;
  // hulls follow the anchor's colour
  if (p.hullId) for (let rr=0; rr<BOARD_H; rr++) for (let cc=0; cc<BOARD_W; cc++) { const q=board[rr][cc]; if (q && q.hullId===p.hullId) q.color=p.color; }
  const mv=document.getElementById("dev-move-select").value;
  if(mv) p.moveAs=mv; else delete p.moveAs;
  syncHulls(r, c);
  closeDevModals(); refreshAfterDevEdit(); setStatus(`Saved: piece now moves like ${mv||p.type}.`, false);
});
document.getElementById("dev-spawn-btn").addEventListener("click", ()=>{
  if(!devSpawning) return;
  const {r,c}=devSpawning;
  const np={color:document.getElementById("dev-spawn-color").value, type:document.getElementById("dev-spawn-type").value};
  if (!footprintFitsAt(r, c, np)) { setStatus(`Not enough room: a ${CUSTOM_PIECES[np.type] ? CUSTOM_PIECES[np.type].name : np.type} needs its whole footprint on the board — pick a square further from the edge.`, false); return; }
  if (!footprintClearForPlace(board, r, c, np)) { setStatus(`Not enough room: a ${CUSTOM_PIECES[np.type] ? CUSTOM_PIECES[np.type].name : np.type} needs its whole footprint clear — another piece is in the way.`, false); return; }
  const mv=document.getElementById("dev-spawn-move").value; if(mv) np.moveAs=mv;
  board[r][c]=np; syncHulls(r, c); closeDevModals(); refreshAfterDevEdit(); setStatus(`Spawned ${TEAM_NAME[np.color]} ${CUSTOM_PIECES[np.type]?CUSTOM_PIECES[np.type].name:np.type}${mv?` (moves like ${mv})`:""}.`, false);
});

updateControlStates();
initGame();
