import { createContext, useContext, useState, useEffect, useCallback, useMemo } from "react";
import { supabase } from "../supabaseClient.js";
import { SEED_JOBS, SEED_APPLICANTS, PORTALS } from "../constants.js";
import { useToast } from "../hooks/useToast.js";
import { fetchJobs } from "../services/jobService.js";
import { fetchApplicants } from "../services/applicantService.js";
import { fetchSurveyNewCount } from "../services/surveyService.js";
import { fetchPendingLeaveCount } from "../services/leaveService.js";
import { fetchTodaySubmittedCount } from "../services/assessmentService.js";
import { onAuthChange, fetchContext, signIn, signOut, consumeSsoHandoff } from "../services/authService.js";

const AppContext = createContext(null);

export function AppProvider({ children }) {
  const [jobs, setJobs] = useState([]);
  const [applicants, setApplicants] = useState([]);
  // ?panel=leave deep-links straight to a panel — used by the "Click Here"
  // link in the leave-request email so approvers land on Leave Requests.
  const [panel, setPanel] = useState(() => {
    if (typeof window === "undefined") return "dashboard";
    return new URLSearchParams(window.location.search).get("panel") || "dashboard";
  });
  const [selectedJob, setSelectedJob] = useState(null);
  // Which policy section the Policies panel should open on. Set by the
  // dashboard's HR Policy cards so "Leave Policy" lands on Leave Policy
  // rather than on whatever tab was open last. Same pattern as selectedJob.
  const [policyCategory, setPolicyCategory] = useState(null);
  // A one-shot note passed between the Attendance page and Daily Attendance:
  // { group, date, back }. Clicking "17 not checked in" on Attendance opens
  // Daily Attendance on those 17 for that date with a way back, and Back
  // returns the date. Same pattern as policyCategory: whichever page reads it
  // clears it, so a later visit from the menu starts fresh.
  const [attendanceFocus, setAttendanceFocus] = useState(null);
  const [modal, setModal] = useState(null);
  const [loading, setLoading] = useState(false);
  const { toast, showToast } = useToast();

  // ── Auth (universal Hagerstone Hub login) ──
  const [session, setSession] = useState(null);
  const [ctx, setCtx] = useState(null);            // { employee_id, name, email, role, modules[] }
  const [authLoading, setAuthLoading] = useState(!!supabase);

  const resolve = useCallback(async (sess) => {
    setSession(sess);
    if (sess) {
      try { setCtx(await fetchContext()); } catch { setCtx(null); }
    } else {
      setCtx(null);
    }
    setAuthLoading(false);
  }, []);

  useEffect(() => {
    if (!supabase) { setJobs(SEED_JOBS); setApplicants(SEED_APPLICANTS); setAuthLoading(false); return; }
    consumeSsoHandoff(); // adopt a Hub tile hand-off (fires onAuthChange when set)
    // onAuthStateChange fires INITIAL_SESSION immediately with the current session.
    // Defer work out of the callback — calling supabase.* inside it deadlocks the auth lock.
    const unsub = onAuthChange((s) => { setTimeout(() => resolve(s), 0); });
    return unsub;
  }, [resolve]);

  // Load hiring data once authenticated.
  useEffect(() => {
    if (!supabase || !session) return;
    let alive = true;
    (async () => {
      setLoading(true);
      try {
        const [j, a] = await Promise.all([fetchJobs(), fetchApplicants()]);
        if (alive) { setJobs(j); setApplicants(a); }
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [session]);

  const refreshApplicants = useCallback(async () => {
    if (!supabase) return;
    setApplicants(await fetchApplicants());
  }, []);

  // ── Nav badge counts ──
  // Lives here rather than in a component because BOTH the top bar and the
  // dashboard show these numbers. When the sidebar and the dashboard each ran
  // their own poller they queried the same three counts twice a minute and
  // could disagree for up to 60s. One source, one timer.
  const [liveCounts, setLiveCounts] = useState({ survey: 0, leave: 0, assessment: 0 });
  useEffect(() => {
    if (!supabase || !session) return;
    let alive = true;
    const refresh = () => {
      Promise.allSettled([fetchSurveyNewCount(), fetchPendingLeaveCount(), fetchTodaySubmittedCount()])
        .then(([s, l, a]) => {
          if (!alive) return;
          setLiveCounts({
            survey:     s.status === "fulfilled" ? s.value : 0,
            leave:      l.status === "fulfilled" ? l.value : 0,
            assessment: a.status === "fulfilled" ? a.value : 0,
          });
        });
    };
    refresh();
    const iv = setInterval(refresh, 60000);
    return () => { alive = false; clearInterval(iv); };
  }, [session]);

  const navBadges = useMemo(() => ({
    jobs:       jobs.filter((j) => PORTALS.some((p) => j[p.id]?.status === "live")).length,
    applicants: applicants.filter((a) => a.stage === "new").length,
    website:    applicants.filter((a) => a.portal === "website" && a.stage === "new").length,
    survey:     liveCounts.survey,
    assessment: liveCounts.assessment,
    leave:      liveCounts.leave,
    calling:    applicants.filter((a) => a.stage === "screening" && a.shortlisted).length
              + applicants.filter((a) => a.stage === "calling").length,
    interviews: applicants.filter((a) => a.stage === "interview").length,
    reference:  applicants.filter((a) => a.stage === "reference").length,
    offers:     applicants.filter((a) => a.stage === "offer").length,
    onboarding: applicants.filter((a) => a.stage === "hired" || a.stage === "onboarding").length,
  }), [jobs, applicants, liveCounts]);

  const login = useCallback(async (email, password) => {
    const { session: s } = await signIn(email, password);
    await resolve(s);
  }, [resolve]);

  const logout = useCallback(async () => {
    await signOut();
    setCtx(null); setSession(null);
    setJobs([]); setApplicants([]);
  }, []);

  const modules = ctx?.modules || [];
  const hasModule = useCallback((m) => modules.includes(m), [modules]);

  const value = {
    jobs, setJobs,
    applicants, setApplicants,
    refreshApplicants,
    panel, setPanel,
    selectedJob, setSelectedJob,
    policyCategory, setPolicyCategory,
    attendanceFocus, setAttendanceFocus,
    navBadges,
    modal, setModal,
    loading,
    toast, showToast,
    // auth
    session, ctx, modules, hasModule, authLoading, login, logout,
  };

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error("useApp must be used within AppProvider");
  return ctx;
}
