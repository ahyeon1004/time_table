import { schoolKey, isBssm } from "./lib/schools.js";
import { resumeRoute } from "./lib/resumeRoute.js";
import { useWebPush } from "./lib/useWebPush.js";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { IconContext } from "@phosphor-icons/react";
import {
  AccountError,
  GoogleAuth,
  PasswordAuth,
  Landing,
  Profile,
} from "./components/Auth.jsx";
import Dashboard from "./components/Dashboard.jsx";
import {
  LessonPicker,
  MovementDialog,
  Notifications,
  ShortDialog,
} from "./components/Settings.jsx";
import { Toast } from "./components/ui.jsx";
import {
  createSchedule,
  addDays,
  dateKey,
  mondayOf,
  movementFor,
  nextLesson,
  parseDate,
} from "./lib/schedule.js";

import { useTimetable } from "./lib/useTimetable.js";

const validPreferences = (value) =>
  value &&
  typeof value.screen === "boolean" &&
  typeof value.sound === "boolean";
const validMovement = (value) =>
  value &&
  typeof value.enabled === "boolean" &&
  typeof value.subjectName === "string" &&
  typeof value.room === "string" &&
  value.room.length <= 40 &&
  ["weekly", "date"].includes(value.scope);
const validMovements = (value) =>
  value &&
  ["recurring", "dates"].every(
    (key) =>
      value[key] &&
      typeof value[key] === "object" &&
      !Array.isArray(value[key]) &&
      Object.values(value[key]).every(validMovement),
  );
const validShortSettings = (value) =>
  value &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.entries(value).every(
    ([key, setting]) =>
      /^\d{4}-\d{2}-\d{2}$/.test(key) &&
      setting &&
      ["morning", "afternoon", "all"].includes(setting.session) &&
      [5, 10].includes(setting.reduction) &&
      [40, 45, 50].includes(setting.lunch),
  );

function usePersistent(key, initial, validate) {
  const [state, setState] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(key));
      return validate(saved) ? saved : initial;
    } catch {
      return initial;
    }
  });
  const [error, setError] = useState(false);
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(state));
      setError(false);
    } catch {
      setError(true);
    }
  }, [key, state]);
  return [state, setState, error];
}
function readRoute() {
  return (window.location.hash.slice(1) || "/").split("?")[0];
}
function TimetableApp({ user, onUser, onSignOut }) {
  const [requestedRoute, setRoute] = useState(readRoute);
  const route = resumeRoute(requestedRoute, user);
  const [profile, setProfile] = useState(user?.profile ?? null);
  const profileError = false;
  const schoolScope = isBssm(profile?.school) ? "" : ":" + schoolKey(profile.school);
  const [movements, setMovements, movementError] = usePersistent(
    `bssm.movements.neis.v1:${user?.id ?? "guest"}${schoolScope}`,
    { recurring: {}, dates: {} },
    validMovements,
  );
  const [shortSettings, setShortSettings, shortError] = usePersistent(
    `bssm.short.neis.v1:${user?.id ?? "guest"}${schoolScope}`,
    {},
    validShortSettings,
  );
  const [preferences, setPreferences, prefError] = usePersistent(
    `bssm.notifications.v1:${user?.id ?? "guest"}`,
    { screen: true, sound: true },
    validPreferences,
  );
  const push = useWebPush({
    user,
    profile,
    movements,
    shortSettings,
    sound: preferences.sound,
  });
  const [week, setWeek] = useState(() => mondayOf(new Date(), true));
  const [clock, setClock] = useState(() => new Date());
  const [previewTime, setPreviewTime] = useState(false);
  const [previewDate, setPreviewDate] = useState(null);
  const previousWeek = useRef(null);
  const now = previewTime && previewDate ? previewDate : clock;
  const dataEnabled =
    Boolean(user && profile) &&
    ["/dashboard", "/notifications"].includes(route);
  const operationalWeek = mondayOf(now, true);
  const live = useTimetable(profile, operationalWeek, dataEnabled);
  const sameWeek = dateKey(week) === dateKey(operationalWeek);
  const selected = useTimetable(profile, week, dataEnabled && !sameWeek);
  const timetable = sameWeek ? live : selected;
  const needsNextWeek =
    live.status === "ready" && !nextLesson(now, shortSettings, live.byDate);
  const lookahead = useTimetable(
    profile,
    addDays(operationalWeek, 7),
    dataEnabled && needsNextWeek,
  );
  const currentLessons = useMemo(
    () => ({ ...live.byDate, ...lookahead.byDate }),
    [live.byDate, lookahead.byDate],
  );
  const [modal, setModal] = useState(null);
  const [toast, setToast] = useState(null);
  const toastTimer = useRef(null);
  const [playing, setPlaying] = useState(false);
  const soundTimer = useRef(null);
  const audioRef = useRef(null);
  const audioBufferRef = useRef(null);
  const notified = useRef(new Set());
  const navigate = useCallback((path) => {
    window.location.hash = path;
  }, []);
  useEffect(() => {
    const changed = () => {
      setRoute(readRoute());
      setModal(null);
    };
    window.addEventListener("hashchange", changed);
    return () => window.removeEventListener("hashchange", changed);
  }, []);
  useEffect(() => {
    const interval = window.setInterval(() => setClock(new Date()), 30_000);
    return () => clearInterval(interval);
  }, []);
  useEffect(() => {
    const labels = {
      "/login": "로그인",
      "/signup": "회원가입",
      "/auth": "Google 인증 안내",
      "/profile": "학생 정보 등록",
      "/account-error": "Google 계정 안내",
      "/dashboard": "주간 시간표",
      "/notifications": "알림 설정",
    };
    document.title = `${labels[route] ?? "시간표"} · BSSM`;
    window.scrollTo({ top: 0, behavior: "instant" });
    const heading = document.querySelector("main h1");
    if (heading) {
      heading.setAttribute("tabindex", "-1");
      heading.focus({ preventScroll: true });
    }
  }, [route]);
  const showToast = useCallback((title, body, notification = false) => {
    window.clearTimeout(toastTimer.current);
    setToast({ title, body, notification });
    toastTimer.current = window.setTimeout(
      () => setToast(null),
      notification ? 7500 : 3500,
    );
  }, []);
  const playSound = useCallback(
    async (manual = false) => {
      try {
        const AudioClass = window.AudioContext || window.webkitAudioContext;
        if (!AudioClass) throw new Error("Audio is not supported");
        if (!audioRef.current || audioRef.current.state === "closed")
          audioRef.current = new AudioClass();
        const context = audioRef.current;
        if (context.state === "suspended") {
          if (!manual) return;
          await context.resume();
        }
        if (!audioBufferRef.current) {
          const response = await fetch("/sounds/round-pop.wav");
          if (!response.ok) throw new Error("Audio could not be loaded");
          audioBufferRef.current = await context.decodeAudioData(
            await response.arrayBuffer(),
          );
        }
        const source = context.createBufferSource();
        source.buffer = audioBufferRef.current;
        source.connect(context.destination);
        source.onended = () => source.disconnect();
        source.start();
        if (manual) {
          clearTimeout(soundTimer.current);
          setPlaying(true);
          soundTimer.current = window.setTimeout(
            () => setPlaying(false),
            audioBufferRef.current.duration * 1000,
          );
        }
      } catch {
        if (manual) showToast("이 브라우저에서는 알림음을 재생할 수 없어요.");
      }
    },
    [showToast],
  );
  useEffect(
    () => () => {
      clearTimeout(toastTimer.current);
      clearTimeout(soundTimer.current);
      if (audioRef.current && audioRef.current.state !== "closed")
        audioRef.current.close().catch(() => {});
    },
    [],
  );
  useEffect(() => {
    if (
      !profile ||
      live.status !== "ready" ||
      previewTime ||
      !preferences.screen ||
      !["/dashboard", "/notifications"].includes(route)
    )
      return;
    const next = nextLesson(now, shortSettings, currentLessons);
    if (!next) return;
    const difference = next.start.getTime() - now.getTime();
    const key = `${profile.grade}-${profile.classroom}:${dateKey(next.date)}:${next.period}`;
    if (difference > 300_000 || difference <= 0 || notified.current.has(key))
      return;
    notified.current.add(key);
    const move = movementFor(
      movements,
      profile,
      next.day,
      next.period,
      next.date,
      next.subject,
    );
    showToast(
      `${Math.ceil(difference / 60_000)}분 뒤 ${next.subject.name} 수업이 시작됩니다.`,
      move.enabled ? `${move.room}로 이동해주세요.` : undefined,
      true,
    );
    if (preferences.sound) void playSound();
  }, [
    now,
    profile,
    live.status,
    currentLessons,
    route,
    shortSettings,
    movements,
    preferences,
    previewTime,
    showToast,
    playSound,
  ]);
  function saveMovement(value) {
    const selection = modal.selection;
    const classKey = `${profile.grade}-${profile.classroom}`;
    const key =
      value.scope === "weekly"
        ? `${classKey}:${selection.day}:${selection.period}`
        : `${classKey}:${dateKey(selection.date)}:${selection.period}`;
    const bucket = value.scope === "weekly" ? "recurring" : "dates";
    setMovements((previous) => {
      const next = {
        ...previous,
        [bucket]: { ...previous[bucket], [key]: value },
      };
      if (value.scope === "weekly") {
        next.dates = { ...previous.dates };
        delete next.dates[
          `${classKey}:${dateKey(selection.date)}:${selection.period}`
        ];
      }
      return next;
    });
    setModal(null);
    showToast("이동 수업 설정을 저장했어요.");
  }
  function togglePreview() {
    if (previewTime) {
      setWeek(previousWeek.current ?? mondayOf(new Date(), true));
      setPreviewTime(false);
    } else {
      const entry = Object.entries(timetable.byDate)
        .sort(([a], [b]) => a.localeCompare(b))
        .find(([, lessons]) => lessons.some(Boolean));
      if (!entry) {
        showToast("먼저 등록된 학교 시간표를 불러와 주세요.");
        return;
      }
      const [date, lessons] = entry;
      const period = lessons[2] ? 2 : lessons.findIndex(Boolean);
      const slot = createSchedule(
        shortSettings[date],
        Math.max(7, lessons.length),
      ).periods[period];
      const target = parseDate(date);
      target.setHours(Math.floor(slot.start / 60), (slot.start % 60) + 1, 0, 0);
      previousWeek.current = week;
      setPreviewDate(target);
      setPreviewTime(true);
      showToast(
        `${target.getMonth() + 1}월 ${target.getDate()}일 ${target.getHours()}:${String(target.getMinutes()).padStart(2, "0")} 기준으로 미리 봅니다.`,
      );
    }
  }
  let page;
  if (!user && ["/profile", "/dashboard", "/notifications"].includes(route))
    page = <PasswordAuth navigate={navigate} onUser={onUser} />;
  else if (["/login", "/signup", "/auth"].includes(route))
    page = <PasswordAuth key={route} signup={route === "/signup"} navigate={navigate} onUser={onUser} />;
  else if (route === "/account-error")
    page = <AccountError navigate={navigate} />;
  else if (
    route === "/profile" ||
    (["/dashboard", "/notifications"].includes(route) && !profile)
  )
    page = (
      <Profile
        profile={profile}
        navigate={navigate}
        onComplete={async (value) => {
          const response = await fetch("/api/auth/profile", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(value),
          });
          const body = await response.json();
          if (!response.ok)
            throw new Error(body.error?.message || "저장하지 못했습니다.");
          onUser(body.user);
          setProfile(body.user.profile);
          setPreviewTime(false);
          navigate("/dashboard");
          showToast("나의 시간표가 준비됐어요.");
        }}
      />
    );
  else if (route === "/dashboard")
    page = (
      <Dashboard
        profile={profile}
        timetable={timetable}
        currentLessons={currentLessons}
        liveStatus={live.status}
        now={now}
        week={week}
        setWeek={setWeek}
        shortSettings={shortSettings}
        movements={movements}
        navigate={navigate}
        onOpen={(type, selection) => setModal({ type, selection })}
        onSignOut={async () => {
          try {
            await onSignOut();
            navigate("/");
          } catch {
            showToast("로그아웃하지 못했습니다. 다시 시도해 주세요.");
          }
        }}
        previewTime={previewTime}
        onTogglePreview={togglePreview}
      />
    );
  else if (route === "/notifications")
    page = (
      <Notifications
        push={push}
        navigate={navigate}
        preferences={preferences}
        onChange={(value) => {
          setPreferences(value);
          showToast("알림 설정을 저장했어요.");
        }}
        playing={playing}
        onPlay={() => void playSound(true)}
        onPreview={(title, body) => {
          showToast(title, body, true);
          if (preferences.sound) void playSound(true);
        }}
      />
    );
  else page = <Landing navigate={navigate} />;
  return (
    <IconContext.Provider value={{ size: 20, weight: "regular" }}>
      {page}
      {(profileError || movementError || shortError || prefError) && (
        <div className="storage-warning" role="alert">
          브라우저 저장소를 사용할 수 없어 변경 사항이 새로고침 후 유지되지 않을
          수 있어요.
        </div>
      )}
      {modal?.type === "movement" && profile && (
        <MovementDialog
          selection={modal.selection}
          profile={profile}
          movements={movements}
          onClose={() => setModal(null)}
          onSave={saveMovement}
        />
      )}
      {modal?.type === "picker" && (
        <LessonPicker
          week={week}
          timetable={timetable}
          onClose={() => setModal(null)}
          onChoose={(selection) => setModal({ type: "movement", selection })}
        />
      )}
      {modal?.type === "short" && (
        <ShortDialog
          initialDate={
            dateKey(mondayOf(now)) === dateKey(week) &&
            now.getDay() > 0 &&
            now.getDay() < 6
              ? now
              : week
          }
          settings={shortSettings}
          onClose={() => setModal(null)}
          onSave={(date, setting) => {
            setShortSettings((previous) => ({ ...previous, [date]: setting }));
            setWeek(mondayOf(parseDate(date)));
            setModal(null);
            showToast("단축수업 설정을 저장했어요.");
          }}
          onRemove={(date) => {
            setShortSettings((previous) => {
              const next = { ...previous };
              delete next[date];
              return next;
            });
            setModal(null);
            showToast("기본 수업 시간으로 되돌렸어요.");
          }}
        />
      )}
      <Toast toast={toast} onClose={() => setToast(null)} />
    </IconContext.Provider>
  );
}

export default function App() {
  const [session, setSession] = useState({
    loading: true,
    user: null,
    error: false,
  });
  const load = useCallback(() => {
    setSession((previous) => ({ ...previous, loading: true, error: false }));
    fetch("/api/auth/session", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const body = await response.json();
        setSession({ loading: false, user: body.user, error: false });
      })
      .catch(() => setSession({ loading: false, user: null, error: true }));
  }, []);
  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => {
    const userId = session.user?.id;
    if (!userId) return;
    let active = true, busy = false, checked = Date.now();
    async function renew() {
      if (document.visibilityState === "hidden" || busy || Date.now() - checked < 3600_000) return;
      busy = true;
      try {
        const response = await fetch("/api/auth/session", { cache: "no-store" });
        if (!response.ok) return;
        const body = await response.json();
        checked = Date.now();
        if (active) setSession(previous => previous.user?.id === userId
          ? { loading: false, user: body.user, error: false } : previous);
      } catch { /* Temporary network failures must not sign the user out. */ }
      finally { busy = false; }
    }
    window.addEventListener("focus", renew);
    document.addEventListener("visibilitychange", renew);
    const timer = setInterval(renew, 6 * 3600_000);
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener("focus", renew);
      document.removeEventListener("visibilitychange", renew);
    };
  }, [session.user?.id]);
  if (session.loading)
    return (
      <main className="auth-page">
        <section className="auth-content" role="status">
          로그인 확인 중…
        </section>
      </main>
    );
  if (session.error)
    return (
      <main className="auth-page">
        <section className="auth-content">
          <p role="alert">서버에 연결하지 못했습니다.</p>
          <button onClick={load}>다시 시도</button>
        </section>
      </main>
    );
  return (
    <TimetableApp
      key={(session.user?.id ?? "guest") + ":" + schoolKey(session.user?.profile?.school)}
      user={session.user}
      onUser={(user) => setSession({ loading: false, user, error: false })}
      onSignOut={async () => {
        const response = await fetch("/api/auth/logout", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        });
        if (!response.ok && response.status !== 401) throw new Error();
        setSession({ loading: false, user: null, error: false });
      }}
    />
  );
}
