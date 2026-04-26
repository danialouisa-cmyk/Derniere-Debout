import { useState, useEffect, useRef } from "react";
import {
  collection, doc, onSnapshot, setDoc, updateDoc,
  arrayUnion, serverTimestamp, getDoc
} from "firebase/firestore";
import { db, messaging, getToken, onMessage } from "./firebase.js";

/* ─── CONFIG ─── */
const MEMBERS_CONFIG = {
  mama:  { name: "Mama",  emoji: "👑", color: "#C4956A", bg: "#1a1208", accent: "#f5dbb5", goalType: "mobilité",      goals: ["Lever les bras sans douleur","Bouger les genoux normalement","Marcher sans souffrir","Réduire l'essoufflement"] },
  dania: { name: "Dania", emoji: "✨", color: "#9B6FA8", bg: "#0f0a14", accent: "#e8c9f5", goalType: "transformation", goals: ["-12 kg","10 000 pas / jour","Masse musculaire (toned)","Nutrition cycle-aware"] },
  mira:  { name: "Mira",  emoji: "🔥", color: "#C4615A", bg: "#140a09", accent: "#f5c4c0", goalType: "endurance",     goals: ["1600–1700 kcal / jour","5 séances / semaine","2 séances low effort","-45 kg d'ici déc. 2026"] },
};
const MEMBER_KEYS = ["mama", "dania", "mira"];
const TABS = ["Dashboard", "Mama", "Dania", "Mira", "Règles"];

/* ─── DEFAULT MEMBER DOC ─── */
const defaultMember = (id) => ({
  id,
  ...MEMBERS_CONFIG[id],
  jokerUsed: false,
  cheatDaysUsed: 0,
  penalties: 0,
  checkIns: [],
  weightLog: [],
  updatedAt: null,
});

/* ─── APP ─── */
export default function App() {
  const [members, setMembers] = useState({});
  const [cagnotte, setCagnotte] = useState(0);
  const [tab, setTab] = useState(0);
  const [modal, setModal] = useState(null);
  const [toast, setToast] = useState(null);
  const [loading, setLoading] = useState(true);
  const [notifStatus, setNotifStatus] = useState("idle"); // idle | granted | denied

  /* ── Real-time listeners ── */
  useEffect(() => {
    const unsubs = [];

    // Members
    MEMBER_KEYS.forEach((id) => {
      const ref = doc(db, "members", id);
      const unsub = onSnapshot(ref, async (snap) => {
        if (!snap.exists()) {
          await setDoc(ref, defaultMember(id));
        } else {
          setMembers((prev) => ({ ...prev, [id]: { ...MEMBERS_CONFIG[id], ...snap.data() } }));
        }
        setLoading(false);
      });
      unsubs.push(unsub);
    });

    // Cagnotte
    const cRef = doc(db, "config", "cagnotte");
    const unsub2 = onSnapshot(cRef, async (snap) => {
      if (!snap.exists()) await setDoc(cRef, { amount: 0 });
      else setCagnotte(snap.data().amount || 0);
    });
    unsubs.push(unsub2);

    return () => unsubs.forEach((u) => u());
  }, []);

  /* ── Toast ── */
  useEffect(() => {
    if (toast) { const t = setTimeout(() => setToast(null), 3200); return () => clearTimeout(t); }
  }, [toast]);
  const showToast = (msg, color = "#4caf50") => setToast({ msg, color });

  /* ── Push notifications ── */
  const requestNotifications = async () => {
    try {
      const perm = await Notification.requestPermission();
      if (perm === "granted") {
        setNotifStatus("granted");
        showToast("🔔 Notifications activées !", "#3498db");
        // Daily reminder via setTimeout (client-side fallback)
        scheduleReminder();
      } else {
        setNotifStatus("denied");
        showToast("Notifications refusées.", "#e74c3c");
      }
    } catch (e) { console.error(e); }
  };

  const scheduleReminder = () => {
    const now = new Date();
    const target = new Date();
    target.setHours(20, 0, 0, 0);
    if (target <= now) target.setDate(target.getDate() + 1);
    const delay = target - now;
    setTimeout(() => {
      new Notification("Dernière Debout 👑", {
        body: "N'oublie pas ton check-in du soir ! 💪",
        icon: "/icon.png",
      });
      scheduleReminder(); // reschedule for tomorrow
    }, delay);
  };

  /* ── Firebase writes ── */
  const updateMember = async (id, data) => {
    await updateDoc(doc(db, "members", id), { ...data, updatedAt: serverTimestamp() });
  };

  const addPenalty = async (id) => {
    const m = members[id];
    await updateMember(id, { penalties: (m.penalties || 0) + 10 });
    await updateDoc(doc(db, "config", "cagnotte"), { amount: cagnotte + 10 });
    showToast(`💸 +10$ dans la cagnotte pour ${m.name} !`, "#e74c3c");
    setModal(null);
  };

  const useJoker = async (id) => {
    const m = members[id];
    if (m.jokerUsed) { showToast("Joker déjà utilisé ce mois !", "#e67e22"); return; }
    await updateMember(id, { jokerUsed: true });
    showToast(`🃏 Joker utilisé par ${m.name} !`, "#3498db");
  };

  const useCheatDay = async (id) => {
    const m = members[id];
    if ((m.cheatDaysUsed || 0) >= 3) { showToast("Plus de cheat days ce mois !", "#e67e22"); return; }
    await updateMember(id, { cheatDaysUsed: (m.cheatDaysUsed || 0) + 1 });
    showToast(`🍕 Cheat day validé pour ${m.name} !`, "#f39c12");
  };

  const addCheckIn = async (id, data) => {
    const m = members[id];
    const entry = { ...data, date: new Date().toISOString() };
    await updateMember(id, { checkIns: [...(m.checkIns || []), entry] });
    showToast("✅ Check-in enregistré !");
    setModal(null);
  };

  const addWeight = async (id, kg) => {
    const m = members[id];
    const entry = { kg: parseFloat(kg), date: new Date().toISOString() };
    await updateMember(id, { weightLog: [...(m.weightLog || []), entry] });
    showToast("⚖️ Poids enregistré !");
    setModal(null);
  };

  const resetMonth = async () => {
    for (const id of MEMBER_KEYS) {
      await updateMember(id, { jokerUsed: false, cheatDaysUsed: 0 });
    }
    showToast("🔄 Nouveau mois lancé !");
    setModal(null);
  };

  /* ── Scoring ── */
  const getScore = (id) => {
    const m = members[id];
    if (!m) return 0;
    return Math.max(0, (m.checkIns?.length || 0) * 5 - ((m.penalties || 0) / 10) * 10);
  };

  const leader = MEMBER_KEYS.reduce((a, b) => getScore(a) >= getScore(b) ? a : b);
  const m = (id) => members[id] || { ...MEMBERS_CONFIG[id], jokerUsed: false, cheatDaysUsed: 0, penalties: 0, checkIns: [], weightLog: [] };

  /* ── Loading ── */
  if (loading) return (
    <div style={{ minHeight: "100vh", background: "#0a0a0a", display: "flex", alignItems: "center", justifyContent: "center", flexDirection: "column", gap: 16 }}>
      <div style={{ fontSize: 40 }}>👑</div>
      <div style={{ color: "#555", fontFamily: "DM Sans, sans-serif", letterSpacing: 3, fontSize: 13 }}>CHARGEMENT...</div>
    </div>
  );

  /* ─── RENDER ─── */
  return (
    <div style={S.root}>
      <style>{css}</style>

      {/* HEADER */}
      <header style={S.header}>
        <div style={S.headerInner}>
          <div>
            <div style={S.headerTitle}>DERNIÈRE DEBOUT</div>
            <div style={S.headerSub}>Constance &gt; Motivation</div>
          </div>
          <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
            {notifStatus !== "granted" && (
              <button className="btn-notif" onClick={requestNotifications}>🔔 Activer rappels</button>
            )}
            <div style={S.cagnotteBox}>
              <div style={S.cagnotteLbl}>🏆 Cagnotte</div>
              <div style={S.cagnotteAmt}>${cagnotte + 250}</div>
              <div style={S.cagnotteSub}>250$ + ${cagnotte} pénalités</div>
            </div>
          </div>
        </div>
        <nav style={S.nav}>
          {TABS.map((t, i) => (
            <button key={t} onClick={() => setTab(i)} style={{ ...S.navBtn, ...(tab === i ? S.navActive : {}) }}>{t}</button>
          ))}
        </nav>
      </header>

      <main style={S.main}>

        {/* ── DASHBOARD ── */}
        {tab === 0 && (
          <div className="fade-in">
            <SectionTitle>Vue d'ensemble • Live 🟢</SectionTitle>

            {/* Leader banner */}
            {members[leader] && (
              <div style={{ ...S.leaderBanner, background: `linear-gradient(135deg, ${m(leader).color}22, ${m(leader).color}44)`, borderColor: m(leader).color }}>
                <span style={{ fontSize: 28 }}>{m(leader).emoji}</span>
                <div>
                  <div style={{ color: m(leader).accent, fontWeight: 700, fontSize: 11, letterSpacing: 2, textTransform: "uppercase" }}>En tête du défi</div>
                  <div style={{ color: "#fff", fontSize: 22, fontFamily: "Playfair Display, serif" }}>{m(leader).name}</div>
                </div>
                <div style={{ marginLeft: "auto" }}>
                  <div style={{ color: m(leader).color, fontSize: 28, fontWeight: 700 }}>{getScore(leader)} pts</div>
                </div>
              </div>
            )}

            {/* Cards */}
            <div style={S.grid3}>
              {MEMBER_KEYS.map((id) => {
                const mem = m(id);
                const weights = mem.weightLog || [];
                const lastW = weights[weights.length - 1];
                return (
                  <div key={id} className="card-hover" style={{ ...S.memberCard, background: `linear-gradient(160deg, ${mem.bg}, #0d0d0d)`, borderColor: mem.color + "55" }} onClick={() => setTab(MEMBER_KEYS.indexOf(id) + 1)}>
                    <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 14 }}>
                      <Avi mem={mem} />
                      <div>
                        <div style={{ color: "#fff", fontWeight: 700, fontSize: 16, fontFamily: "Playfair Display, serif" }}>{mem.name}</div>
                        <div style={{ color: mem.color, fontSize: 11, textTransform: "uppercase", letterSpacing: 1.5 }}>{mem.goalType}</div>
                      </div>
                      {id === leader && <div style={S.crownBadge}>👑 Leader</div>}
                    </div>
                    <div style={S.statRow}>
                      <Pill label="Score" val={`${getScore(id)} pts`} color={mem.color} />
                      <Pill label="Check-ins" val={mem.checkIns?.length || 0} color={mem.color} />
                      <Pill label="Pénalités" val={`${mem.penalties || 0}$`} color="#e74c3c" />
                    </div>
                    <div style={S.badgeRow}>
                      <Bdg label={`🃏 ${mem.jokerUsed ? "Joker ✗" : "Joker ✓"}`} used={mem.jokerUsed} color={mem.color} />
                      <Bdg label={`🍕 ${mem.cheatDaysUsed || 0}/3`} used={(mem.cheatDaysUsed || 0) >= 3} color={mem.color} />
                    </div>
                    {lastW && <div style={{ color: "#666", fontSize: 11, marginTop: 10 }}>Dernier poids : <span style={{ color: mem.accent }}>{lastW.kg} kg</span></div>}
                  </div>
                );
              })}
            </div>

            <div style={{ textAlign: "center", marginTop: 32 }}>
              <button className="btn-secondary" onClick={() => setModal({ type: "resetMonth" })}>🔄 Nouveau mois</button>
            </div>
          </div>
        )}

        {/* ── MEMBER PROFILE ── */}
        {[1, 2, 3].includes(tab) && (() => {
          const id = MEMBER_KEYS[tab - 1];
          const mem = m(id);
          const checkins = mem.checkIns || [];
          const weights = mem.weightLog || [];

          return (
            <div className="fade-in">
              <div style={{ ...S.profileHeader, background: `linear-gradient(135deg, ${mem.bg} 0%, #111 100%)`, borderBottom: `2px solid ${mem.color}33` }}>
                <AviLg mem={mem} />
                <div>
                  <h1 style={{ color: "#fff", fontFamily: "Playfair Display, serif", fontSize: 30, margin: 0 }}>{mem.name}</h1>
                  <div style={{ color: mem.color, letterSpacing: 2, textTransform: "uppercase", fontSize: 11 }}>{mem.goalType}</div>
                </div>
                <div style={{ marginLeft: "auto", display: "flex", gap: 14, flexWrap: "wrap" }}>
                  <ScoreBig val={getScore(id)} label="Score" color={mem.color} />
                  <ScoreBig val={`${mem.penalties || 0}$`} label="Pénalités" color="#e74c3c" />
                  <ScoreBig val={checkins.length} label="Check-ins" color={mem.color} />
                </div>
              </div>

              <div style={S.actionRow}>
                <button className="btn-primary" style={{ "--c": mem.color }} onClick={() => setModal({ type: "checkin", id })}>✅ Check-in</button>
                <button className="btn-primary" style={{ "--c": mem.color }} onClick={() => setModal({ type: "weight", id })}>⚖️ Poids</button>
                <button className="btn-secondary" onClick={() => useJoker(id)} disabled={mem.jokerUsed} style={{ opacity: mem.jokerUsed ? 0.4 : 1 }}>🃏 Joker {mem.jokerUsed ? "(utilisé)" : "(dispo)"}</button>
                <button className="btn-secondary" onClick={() => useCheatDay(id)} disabled={(mem.cheatDaysUsed || 0) >= 3} style={{ opacity: (mem.cheatDaysUsed || 0) >= 3 ? 0.4 : 1 }}>🍕 Cheat day ({mem.cheatDaysUsed || 0}/3)</button>
                <button className="btn-danger" onClick={() => setModal({ type: "penalty", id })}>💸 Signaler triche</button>
              </div>

              <SectionTitle>Objectifs</SectionTitle>
              <div style={S.goalGrid}>
                {mem.goals?.map((g, i) => (
                  <div key={i} style={{ ...S.goalItem, borderLeft: `3px solid ${mem.color}` }}>
                    <span style={{ color: mem.color, marginRight: 8 }}>→</span>
                    <span style={{ color: "#ddd" }}>{g}</span>
                  </div>
                ))}
              </div>

              {weights.length > 0 && (<><SectionTitle>Évolution du poids</SectionTitle><WeightChart logs={weights} color={mem.color} accent={mem.accent} /></>)}

              {checkins.length > 0 && (
                <><SectionTitle>Historique des check-ins</SectionTitle>
                <div style={S.timeline}>
                  {[...checkins].reverse().slice(0, 12).map((c, i) => (
                    <div key={i} style={S.timelineItem}>
                      <div style={{ ...S.timelineDot, background: mem.color }} />
                      <div>
                        <div style={{ color: "#666", fontSize: 11 }}>{new Date(c.date).toLocaleDateString("fr-FR", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</div>
                        <div style={{ color: "#ccc", fontSize: 13, marginTop: 2 }}>
                          {c.meals && <span>🍽 Repas ✓ </span>}
                          {c.activity && <span>🏃 Activité ✓ </span>}
                          {c.note && <span style={{ color: "#666" }}>— {c.note}</span>}
                        </div>
                      </div>
                    </div>
                  ))}
                </div></>
              )}
            </div>
          );
        })()}

        {/* ── RÈGLES ── */}
        {tab === 4 && (
          <div className="fade-in">
            <SectionTitle>Les règles du défi</SectionTitle>
            {[
              { emoji: "💰", title: "Grand Prix", color: "#f1c40f", body: "La gagnante remporte 250$ + la cagnotte complète des pénalités. Plus quelqu'un triche, plus la gagnante devient riche. Ambiance." },
              { emoji: "🚫", title: "Pénalités — Triche", color: "#e74c3c", body: "+10$ dans la cagnotte par infraction. Triche = mensonge, preuve fake, \"oublis\" stratégiques… on connaît les classiques." },
              { emoji: "🃏", title: "Joker — 1x / mois", color: "#3498db", body: "Skip n'importe quelle obligation sans justification. Même \"j'avais pas envie\" — on respecte l'honnêteté brute." },
              { emoji: "🍕", title: "Cheat Days — 3x / mois", color: "#f39c12", body: "Journées libres côté alimentation. Pas une semaine complète déguisée — on n'est pas dupes." },
              { emoji: "🏆", title: "Conditions de victoire", color: "#9B6FA8", body: "La plus constante, qui respecte le mieux ses objectifs, et se rapproche le plus de son but. On compare l'effort et la progression, pas juste le chiffre." },
            ].map((r) => (
              <div key={r.title} style={{ background: "#111", border: `1px solid ${r.color}44`, borderLeft: `4px solid ${r.color}`, borderRadius: 12, padding: "16px 20px", marginBottom: 12 }}>
                <div style={{ display: "flex", gap: 10, alignItems: "center", marginBottom: 8 }}>
                  <span style={{ fontSize: 20 }}>{r.emoji}</span>
                  <span style={{ color: r.color, fontWeight: 700, fontSize: 14 }}>{r.title}</span>
                </div>
                <p style={{ color: "#bbb", fontSize: 13, lineHeight: 1.7, margin: 0 }}>{r.body}</p>
              </div>
            ))}
          </div>
        )}
      </main>

      {/* MODALS */}
      {modal && (
        <div style={S.overlay} onClick={() => setModal(null)}>
          <div style={S.modalBox} onClick={(e) => e.stopPropagation()}>
            {modal.type === "checkin" && <CheckInModal id={modal.id} mem={m(modal.id)} onSubmit={addCheckIn} onClose={() => setModal(null)} />}
            {modal.type === "weight" && <WeightModal id={modal.id} mem={m(modal.id)} onSubmit={addWeight} onClose={() => setModal(null)} />}
            {modal.type === "penalty" && (
              <div>
                <h2 style={S.modalTitle}>⚠️ Signaler une triche</h2>
                <p style={{ color: "#aaa", marginBottom: 20 }}>+<strong style={{ color: "#e74c3c" }}>10$</strong> dans la cagnotte pour <strong>{m(modal.id).name}</strong> ?</p>
                <div style={S.modalBtns}>
                  <button className="btn-danger" onClick={() => addPenalty(modal.id)}>Confirmer</button>
                  <button className="btn-secondary" onClick={() => setModal(null)}>Annuler</button>
                </div>
              </div>
            )}
            {modal.type === "resetMonth" && (
              <div>
                <h2 style={S.modalTitle}>🔄 Nouveau mois</h2>
                <p style={{ color: "#aaa", marginBottom: 20 }}>Réinitialise jokers et cheat days. Check-ins et poids conservés.</p>
                <div style={S.modalBtns}>
                  <button className="btn-primary" style={{ "--c": "#3498db" }} onClick={resetMonth}>Confirmer</button>
                  <button className="btn-secondary" onClick={() => setModal(null)}>Annuler</button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {toast && <div style={{ ...S.toast, background: toast.color }}>{toast.msg}</div>}
    </div>
  );
}

/* ─── SMALL COMPONENTS ─── */
const Avi = ({ mem }) => <div style={{ width: 42, height: 42, borderRadius: "50%", border: `2px solid ${mem.color}`, background: mem.color + "33", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 20, flexShrink: 0 }}>{mem.emoji}</div>;
const AviLg = ({ mem }) => <div style={{ width: 60, height: 60, borderRadius: "50%", border: `2px solid ${mem.color}`, background: mem.color + "22", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 30, flexShrink: 0 }}>{mem.emoji}</div>;
const Pill = ({ label, val, color }) => <div style={{ background: "#1a1a1a", borderRadius: 8, padding: "5px 10px", textAlign: "center", minWidth: 60 }}><div style={{ color, fontWeight: 700, fontSize: 14 }}>{val}</div><div style={{ color: "#555", fontSize: 10 }}>{label}</div></div>;
const Bdg = ({ label, used, color }) => <div style={{ background: used ? "#1a1a1a" : `${color}22`, border: `1px solid ${used ? "#333" : color + "66"}`, borderRadius: 20, padding: "3px 10px", fontSize: 11, color: used ? "#555" : "#ddd" }}>{label}</div>;
const ScoreBig = ({ val, label, color }) => <div style={{ textAlign: "center", minWidth: 65 }}><div style={{ color, fontWeight: 700, fontSize: 24, fontFamily: "Playfair Display, serif" }}>{val}</div><div style={{ color: "#555", fontSize: 10, textTransform: "uppercase", letterSpacing: 1 }}>{label}</div></div>;
const SectionTitle = ({ children }) => <div style={{ color: "#555", fontSize: 10, letterSpacing: 3, textTransform: "uppercase", marginBottom: 14, marginTop: 28, paddingBottom: 8, borderBottom: "1px solid #1a1a1a" }}>{children}</div>;

function CheckInModal({ id, mem, onSubmit, onClose }) {
  const [meals, setMeals] = useState(false);
  const [activity, setActivity] = useState(false);
  const [note, setNote] = useState("");
  return (
    <div>
      <h2 style={S.modalTitle}>✅ Check-in — {mem.name}</h2>
      <label style={S.checkLabel}><input type="checkbox" checked={meals} onChange={(e) => setMeals(e.target.checked)} style={{ marginRight: 10 }} /><span>🍽 Photos repas envoyées</span></label>
      <label style={S.checkLabel}><input type="checkbox" checked={activity} onChange={(e) => setActivity(e.target.checked)} style={{ marginRight: 10 }} /><span>🏃 Activité physique prouvée</span></label>
      <input style={S.input} placeholder="Note optionnelle..." value={note} onChange={(e) => setNote(e.target.value)} />
      <div style={S.modalBtns}>
        <button className="btn-primary" style={{ "--c": mem.color }} onClick={() => onSubmit(id, { meals, activity, note })}>Valider</button>
        <button className="btn-secondary" onClick={onClose}>Annuler</button>
      </div>
    </div>
  );
}

function WeightModal({ id, mem, onSubmit, onClose }) {
  const [kg, setKg] = useState("");
  return (
    <div>
      <h2 style={S.modalTitle}>⚖️ Poids — {mem.name}</h2>
      <input style={S.input} type="number" placeholder="Ex: 68.5" value={kg} onChange={(e) => setKg(e.target.value)} />
      <div style={S.modalBtns}>
        <button className="btn-primary" style={{ "--c": mem.color }} onClick={() => kg && onSubmit(id, kg)} disabled={!kg}>Enregistrer</button>
        <button className="btn-secondary" onClick={onClose}>Annuler</button>
      </div>
    </div>
  );
}

function WeightChart({ logs, color, accent }) {
  const vals = logs.map((l) => l.kg);
  const min = Math.floor(Math.min(...vals) - 1);
  const max = Math.ceil(Math.max(...vals) + 1);
  const range = max - min || 1;
  const W = 500, H = 130, pX = 36, pY = 18;
  const pts = logs.map((l, i) => ({
    x: pX + (i / Math.max(logs.length - 1, 1)) * (W - pX * 2),
    y: pY + ((max - l.kg) / range) * (H - pY * 2),
    kg: l.kg,
    date: new Date(l.date).toLocaleDateString("fr-FR", { day: "numeric", month: "short" }),
  }));
  const path = pts.map((p, i) => `${i === 0 ? "M" : "L"} ${p.x} ${p.y}`).join(" ");
  const area = path + ` L ${pts[pts.length - 1].x} ${H} L ${pts[0].x} ${H} Z`;
  const delta = vals[vals.length - 1] - vals[0];
  return (
    <div style={{ background: "#111", borderRadius: 12, padding: 14, border: `1px solid ${color}33` }}>
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", height: "auto" }}>
        <defs><linearGradient id="wg" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={color} stopOpacity="0.25" /><stop offset="100%" stopColor={color} stopOpacity="0" /></linearGradient></defs>
        <path d={area} fill="url(#wg)" />
        <path d={path} fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        {pts.map((p, i) => (
          <g key={i}>
            <circle cx={p.x} cy={p.y} r={4} fill={color} />
            <text x={p.x} y={p.y - 7} fill={accent} fontSize="9" textAnchor="middle">{p.kg}</text>
            {(i === 0 || i === pts.length - 1) && <text x={p.x} y={H - 3} fill="#444" fontSize="8" textAnchor="middle">{p.date}</text>}
          </g>
        ))}
      </svg>
      {logs.length >= 2 && <div style={{ textAlign: "center", fontSize: 12, color: delta < 0 ? "#2ecc71" : "#e74c3c", marginTop: 4 }}>{delta < 0 ? "↓" : "↑"} {Math.abs(delta).toFixed(1)} kg depuis le début</div>}
    </div>
  );
}

/* ─── STYLES ─── */
const S = {
  root: { minHeight: "100vh", background: "#0a0a0a", color: "#fff", fontFamily: "'DM Sans', sans-serif" },
  header: { background: "#0d0d0d", borderBottom: "1px solid #1a1a1a", position: "sticky", top: 0, zIndex: 100 },
  headerInner: { display: "flex", justifyContent: "space-between", alignItems: "center", padding: "14px 22px", flexWrap: "wrap", gap: 10 },
  headerTitle: { fontFamily: "'Playfair Display', serif", fontSize: 18, color: "#fff", letterSpacing: 2 },
  headerSub: { color: "#444", fontSize: 10, letterSpacing: 3, textTransform: "uppercase" },
  cagnotteBox: { background: "linear-gradient(135deg, #1a1408, #0a0a0a)", border: "1px solid #C4956A44", borderRadius: 10, padding: "8px 16px", textAlign: "right" },
  cagnotteLbl: { color: "#C4956A", fontSize: 10, letterSpacing: 2, textTransform: "uppercase" },
  cagnotteAmt: { color: "#fff", fontSize: 22, fontWeight: 700, fontFamily: "'Playfair Display', serif" },
  cagnotteSub: { color: "#555", fontSize: 10 },
  nav: { display: "flex", gap: 4, padding: "0 22px 10px", overflowX: "auto" },
  navBtn: { background: "none", border: "1px solid #1f1f1f", color: "#666", padding: "6px 14px", borderRadius: 20, cursor: "pointer", fontSize: 12, letterSpacing: 0.5, whiteSpace: "nowrap", transition: "all .2s" },
  navActive: { background: "#1a1a1a", borderColor: "#444", color: "#fff" },
  main: { maxWidth: 840, margin: "0 auto", padding: "28px 18px 80px" },
  grid3: { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(230px, 1fr))", gap: 14 },
  memberCard: { border: "1px solid", borderRadius: 14, padding: 18, cursor: "pointer", transition: "transform .2s" },
  statRow: { display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 10 },
  badgeRow: { display: "flex", gap: 6, flexWrap: "wrap" },
  crownBadge: { marginLeft: "auto", background: "#C4956A22", color: "#C4956A", fontSize: 10, padding: "2px 8px", borderRadius: 12, border: "1px solid #C4956A44" },
  leaderBanner: { border: "1px solid", borderRadius: 14, padding: "16px 20px", display: "flex", alignItems: "center", gap: 14, marginBottom: 20, flexWrap: "wrap" },
  profileHeader: { display: "flex", alignItems: "center", gap: 18, padding: "20px 0", marginBottom: 6, flexWrap: "wrap" },
  actionRow: { display: "flex", gap: 8, flexWrap: "wrap", margin: "16px 0" },
  goalGrid: { display: "grid", gap: 7 },
  goalItem: { background: "#111", padding: "9px 14px", borderRadius: 8, display: "flex", alignItems: "center", fontSize: 13 },
  timeline: { display: "flex", flexDirection: "column" },
  timelineItem: { display: "flex", gap: 12, alignItems: "flex-start", padding: "10px 0", borderBottom: "1px solid #131313" },
  timelineDot: { width: 7, height: 7, borderRadius: "50%", marginTop: 5, flexShrink: 0 },
  overlay: { position: "fixed", inset: 0, background: "rgba(0,0,0,0.88)", zIndex: 200, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 },
  modalBox: { background: "#111", border: "1px solid #222", borderRadius: 14, padding: 26, maxWidth: 400, width: "100%" },
  modalTitle: { fontFamily: "'Playfair Display', serif", color: "#fff", fontSize: 18, marginBottom: 14, marginTop: 0 },
  modalBtns: { display: "flex", gap: 10, marginTop: 18, flexWrap: "wrap" },
  checkLabel: { display: "flex", alignItems: "center", color: "#ccc", padding: "10px 0", cursor: "pointer", borderBottom: "1px solid #1a1a1a", fontSize: 13 },
  input: { width: "100%", background: "#1a1a1a", border: "1px solid #2a2a2a", borderRadius: 8, padding: "10px 12px", color: "#fff", fontSize: 13, marginTop: 10, boxSizing: "border-box", outline: "none" },
  toast: { position: "fixed", bottom: 24, left: "50%", transform: "translateX(-50%)", padding: "11px 22px", borderRadius: 22, color: "#fff", fontWeight: 600, fontSize: 13, zIndex: 300, boxShadow: "0 8px 32px rgba(0,0,0,0.5)", whiteSpace: "nowrap" },
};

const css = `
  @import url('https://fonts.googleapis.com/css2?family=Playfair+Display:wght@400;700&family=DM+Sans:wght@400;500;600;700&display=swap');
  * { box-sizing: border-box; }
  .fade-in { animation: fadeIn .3s ease; }
  @keyframes fadeIn { from { opacity:0; transform:translateY(8px); } to { opacity:1; transform:none; } }
  .card-hover:hover { transform: translateY(-3px); }
  .btn-primary { background: linear-gradient(135deg, var(--c,#555), color-mix(in srgb, var(--c,#555) 70%, #fff)); color:#fff; border:none; padding:9px 16px; border-radius:22px; cursor:pointer; font-weight:600; font-size:12px; transition:opacity .2s,transform .15s; font-family:'DM Sans',sans-serif; }
  .btn-primary:hover { opacity:.85; transform:translateY(-1px); }
  .btn-primary:disabled { opacity:.35; cursor:not-allowed; transform:none; }
  .btn-secondary { background:#1a1a1a; color:#999; border:1px solid #2a2a2a; padding:9px 16px; border-radius:22px; cursor:pointer; font-size:12px; transition:all .2s; font-family:'DM Sans',sans-serif; font-weight:500; }
  .btn-secondary:hover { background:#222; color:#fff; border-color:#444; }
  .btn-secondary:disabled { opacity:.35; cursor:not-allowed; }
  .btn-danger { background:#1a0808; color:#e74c3c; border:1px solid #e74c3c44; padding:9px 16px; border-radius:22px; cursor:pointer; font-size:12px; transition:all .2s; font-family:'DM Sans',sans-serif; font-weight:500; }
  .btn-danger:hover { background:#e74c3c22; border-color:#e74c3c; }
  .btn-notif { background:#0d1a2a; color:#3498db; border:1px solid #3498db44; padding:7px 14px; border-radius:20px; cursor:pointer; font-size:11px; font-family:'DM Sans',sans-serif; transition:all .2s; }
  .btn-notif:hover { background:#3498db22; }
  ::-webkit-scrollbar { width:3px; height:3px; }
  ::-webkit-scrollbar-track { background:#0a0a0a; }
  ::-webkit-scrollbar-thumb { background:#222; border-radius:2px; }
  input[type=checkbox] { accent-color:#555; }
`;
