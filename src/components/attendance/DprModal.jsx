import { useEffect, useState } from "react";
import { validateDprForm } from "../../lib/dprForm.js";
import "./DprModal.css";

// The DPR popup. It owns no data: the values live in AttendancePortal, so
// closing and reopening it shows exactly what was typed. "Done" only closes
// when every required field is valid; "Close" always closes and never marks
// the report complete.
export default function DprModal({ type, form, onChange, onDone, onClose }) {
  // Errors appear after the first press of Done, then update as they are fixed.
  const [tried, setTried] = useState(false);
  const { errors } = validateDprForm(type, form);
  const shown = tried ? errors : {};

  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.removeEventListener("keydown", onKey); document.body.style.overflow = prev; };
  }, [onClose]);

  const set = (k) => (e) => onChange({ ...form, [k]: e.target.value });

  const done = () => {
    setTried(true);
    const res = validateDprForm(type, form);
    if (res.ok) onDone();
  };

  const text = (k, label, { required = true, rows = 3, placeholder = "" } = {}) => (
    <div className="dpr-field">
      <label className={`ap-label${required ? " req" : ""}`} htmlFor={`dpr-${k}`}>{label}</label>
      <textarea
        id={`dpr-${k}`}
        className={`ap-input${shown[k] ? " dpr-invalid" : ""}`}
        rows={rows}
        value={form[k] ?? ""}
        placeholder={placeholder}
        onChange={set(k)}
      />
      {shown[k] && <div className="dpr-err">{shown[k]}</div>}
    </div>
  );

  const count = (k, label) => (
    <div className="dpr-field">
      <label className="ap-label req" htmlFor={`dpr-${k}`}>{label}</label>
      <input
        id={`dpr-${k}`}
        className={`ap-input${shown[k] ? " dpr-invalid" : ""}`}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        value={form[k] ?? ""}
        onChange={set(k)}
        onFocus={(e) => e.target.select()}
      />
      {shown[k] && <div className="dpr-err">{shown[k]}</div>}
    </div>
  );

  return (
    <div className="dpr-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="dpr-sheet" role="dialog" aria-modal="true" aria-labelledby="dpr-title">
        <div className="dpr-head">
          <div>
            <div id="dpr-title" className="dpr-title">
              {type === "office" ? "Office DPR" : "Site DPR"}
            </div>
            <div className="dpr-sub">Daily Progress Report · required before check-out</div>
          </div>
          <button className="dpr-x" onClick={onClose} aria-label="Close">✕</button>
        </div>

        <div className="dpr-body">
          {type === "office" ? (
            text("office_work", "What work did you complete today?", { rows: 8, placeholder: "Describe the work you completed today…" })
          ) : (
            <>
              <div className="dpr-section">Manpower</div>
              <div className="dpr-two">
                {count("on_roll_manpower", "On-roll Manpower")}
                {count("off_roll_manpower", "Off-roll Manpower")}
              </div>

              <div className="dpr-section">Progress</div>
              {text("todays_target", "Today's Target")}
              {text("todays_achievement", "Today's Achievement")}
              {text("downfall", "Downfall / Shortfall", { placeholder: "Write “None” if there was no shortfall" })}

              <div className="dpr-section">Procurement</div>
              {text("procurement", "Material / Procurement Requirements", { required: false, placeholder: "Optional" })}
            </>
          )}
        </div>

        {tried && Object.keys(errors).length > 0 && (
          <div className="ap-error dpr-summary">Please complete the highlighted fields.</div>
        )}

        <div className="dpr-foot">
          <button className="dpr-btn-close" onClick={onClose}>Close</button>
          <button className="ap-btn-primary dpr-btn-done" onClick={done}>Done</button>
        </div>
      </div>
    </div>
  );
}
