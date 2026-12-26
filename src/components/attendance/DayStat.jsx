// A number card for one day's attendance. With onClick it is a button: the
// number opens the list of people behind it. Used by the Attendance page and by
// Daily Attendance, so a count looks and behaves the same in both places.
export default function DayStat({ tone, value, label, note, onClick, active, hint = "View list →", valueColor }) {
  const clickable = typeof onClick === "function";
  return (
    <div
      className={`stat-card ${tone}`}
      role={clickable ? "button" : undefined}
      tabIndex={clickable ? 0 : undefined}
      aria-pressed={clickable && active !== undefined ? !!active : undefined}
      onClick={onClick}
      onKeyDown={clickable ? (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onClick(); } } : undefined}
      style={{
        cursor: clickable ? "pointer" : "default",
        borderColor: active ? "#e8a24a" : undefined,
        boxShadow: active ? "0 0 0 2px rgba(232,162,74,0.35)" : undefined,
      }}
    >
      <div className="stat-val" style={valueColor ? { color: valueColor } : undefined}>{value ?? "—"}</div>
      <div className="stat-lbl">{label}</div>
      {note ? <div style={{ fontSize: 11, color: "#b0a898", marginTop: 3 }}>{note}</div> : null}
      {clickable && hint ? <div style={{ fontSize: 11, fontWeight: 700, color: "#c97a2a", marginTop: 8 }}>{hint}</div> : null}
    </div>
  );
}
