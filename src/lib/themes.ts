import { appStorage } from "./appStorage";

export type AppThemeKey =
  | "wavedrift"
  | "tokyo_night"
  | "emerald"
  | "amber"
  | "crimson"
  | "amethyst"
  | "sapphire"
  | "obsidian"
  | "nordic"
  | "rose_gold";

export interface AppThemeColors {
  bg: string;
  panel: string;
  panel2: string;
  panel3: string;
  border: string;
  text: string;
  textDim: string;
  textFaint: string;
  cyan: string; // Основной акцент
  indigo: string; // Вторичный акцент
  violet: string; // Третичный акцент
  grad: string; // Градиент прогресс-баров и бейджей
}

export interface AppTheme {
  id: AppThemeKey;
  name: string;
  subtitle: string;
  description: string;
  icon: string;
  tag: string;
  colors: AppThemeColors;
  palette: string[]; // Набор цветов для превью
}

export const APP_THEMES: Record<AppThemeKey, AppTheme> = {
  wavedrift: {
    id: "wavedrift",
    name: "Wavedrift Cyber",
    subtitle: "Фирменная палитра",
    description: "Глубокий тёмно-синий фон с фирменным бирюзовым и фиолетовым акцентом.",
    icon: "🌊",
    tag: "Фирменная",
    colors: {
      bg: "#090a14",
      panel: "#0f1122",
      panel2: "#16182e",
      panel3: "#1e223e",
      border: "rgba(255, 255, 255, 0.06)",
      text: "#f8fafc",
      textDim: "#e2e8f0",
      textFaint: "#94a3b8",
      cyan: "#2fd8e6",
      indigo: "#6d5bf6",
      violet: "#b158f0",
      grad: "linear-gradient(135deg, #2fd8e6 0%, #6d5bf6 60%, #b158f0 100%)",
    },
    palette: ["#2fd8e6", "#6d5bf6", "#b158f0", "#1e223e", "#090a14"],
  },

  tokyo_night: {
    id: "tokyo_night",
    name: "Tokyo Night",
    subtitle: "Ночной Токио",
    description: "Культовая японская ночная палитра: глубокий индиго, лазурный свет, неоновый коралл и мягкий аметист.",
    icon: "🗼",
    tag: "Популярная",
    colors: {
      bg: "#0d0f18",
      panel: "#161927",
      panel2: "#1c2033",
      panel3: "#232840",
      border: "rgba(122, 162, 247, 0.16)",
      text: "#d5deff",
      textDim: "#c0caf5",
      textFaint: "#9aa5ce",
      cyan: "#7aa2f7",
      indigo: "#bb9af7",
      violet: "#f7768e",
      grad: "linear-gradient(120deg, #7aa2f7, #bb9af7 55%, #f7768e)",
    },
    palette: ["#7aa2f7", "#bb9af7", "#f7768e", "#232840", "#0d0f18"],
  },

  emerald: {
    id: "emerald",
    name: "Emerald Matrix",
    subtitle: "Изумрудный",
    description: "Тёмный хвойный фон с мягкими изумрудными и нефритовыми оттенками.",
    icon: "🌲",
    tag: "Природа",
    colors: {
      bg: "#06110d",
      panel: "#0c1d17",
      panel2: "#12271f",
      panel3: "#183329",
      border: "rgba(52, 211, 153, 0.15)",
      text: "#f0fdf4",
      textDim: "#bbf7d0",
      textFaint: "#86efac",
      cyan: "#10b981",
      indigo: "#059669",
      violet: "#34d399",
      grad: "linear-gradient(120deg, #34d399, #10b981 55%, #059669)",
    },
    palette: ["#10b981", "#34d399", "#14b8a6", "#183329", "#06110d"],
  },

  amber: {
    id: "amber",
    name: "Amber Gold & Walnut",
    subtitle: "Тёплый янтарь",
    description: "Тёплый тёмный орех с янтарным и золотистым акцентом.",
    icon: "💡",
    tag: "Hi-Fi ламповый",
    colors: {
      bg: "#120d09",
      panel: "#1c150f",
      panel2: "#251c14",
      panel3: "#30241b",
      border: "rgba(245, 158, 11, 0.16)",
      text: "#fffbeb",
      textDim: "#fde68a",
      textFaint: "#e2b88f",
      cyan: "#f59e0b",
      indigo: "#ea580c",
      violet: "#fbbf24",
      grad: "linear-gradient(120deg, #fbbf24, #f59e0b 50%, #ea580c)",
    },
    palette: ["#f59e0b", "#fbbf24", "#ea580c", "#30241b", "#120d09"],
  },

  crimson: {
    id: "crimson",
    name: "Crimson Eclipse",
    subtitle: "Рубиновый",
    description: "Тёмный графитовый фон с глубоким карминово-рубиновым акцентом.",
    icon: "🩸",
    tag: "Драматичная",
    colors: {
      bg: "#12080a",
      panel: "#1c0e12",
      panel2: "#251318",
      panel3: "#321a22",
      border: "rgba(244, 63, 94, 0.16)",
      text: "#fff1f2",
      textDim: "#fecdd3",
      textFaint: "#e594a3",
      cyan: "#f43f5e",
      indigo: "#e11d48",
      violet: "#fb7185",
      grad: "linear-gradient(120deg, #fb7185, #f43f5e 55%, #9f1239)",
    },
    palette: ["#f43f5e", "#fb7185", "#e11d48", "#321a22", "#12080a"],
  },

  amethyst: {
    id: "amethyst",
    name: "Amethyst Synthwave",
    subtitle: "Аметистовый",
    description: "Глубокий фиолетовый фон с сиреневыми и пурпурными акцентами.",
    icon: "🔮",
    tag: "Ретро-синт",
    colors: {
      bg: "#0e0919",
      panel: "#171028",
      panel2: "#1f1635",
      panel3: "#291e45",
      border: "rgba(192, 132, 252, 0.16)",
      text: "#fae8ff",
      textDim: "#e9d5ff",
      textFaint: "#c4a1e8",
      cyan: "#c084fc",
      indigo: "#e879f9",
      violet: "#818cf8",
      grad: "linear-gradient(120deg, #e879f9, #c084fc 50%, #818cf8)",
    },
    palette: ["#c084fc", "#e879f9", "#818cf8", "#291e45", "#0e0919"],
  },

  sapphire: {
    id: "sapphire",
    name: "Sapphire Abyss",
    subtitle: "Сапфировый",
    description: "Глубокий синий фон со светлыми голубыми акцентами.",
    icon: "💎",
    tag: "Океан",
    colors: {
      bg: "#060d19",
      panel: "#0b172a",
      panel2: "#10203a",
      panel3: "#162a4c",
      border: "rgba(56, 189, 248, 0.15)",
      text: "#f0f9ff",
      textDim: "#bae6fd",
      textFaint: "#93c5fd",
      cyan: "#38bdf8",
      indigo: "#2563eb",
      violet: "#6366f1",
      grad: "linear-gradient(120deg, #38bdf8, #2563eb 55%, #6366f1)",
    },
    palette: ["#38bdf8", "#2563eb", "#6366f1", "#162a4c", "#060d19"],
  },

  obsidian: {
    id: "obsidian",
    name: "Obsidian Monochrome",
    subtitle: "Монохром",
    description: "Нейтральный тёмный монохром с белыми и серыми акцентами.",
    icon: "🖤",
    tag: "Студийный",
    colors: {
      bg: "#09090b",
      panel: "#121215",
      panel2: "#18181c",
      panel3: "#222228",
      border: "rgba(255, 255, 255, 0.13)",
      text: "#ffffff",
      textDim: "#e2e8f0",
      textFaint: "#94a3b8",
      cyan: "#e2e8f0",
      indigo: "#94a3b8",
      violet: "#64748b",
      grad: "linear-gradient(120deg, #ffffff, #cbd5e1 55%, #94a3b8)",
    },
    palette: ["#ffffff", "#e2e8f0", "#94a3b8", "#222228", "#09090b"],
  },

  nordic: {
    id: "nordic",
    name: "Nordic Frost",
    subtitle: "Северный лёд",
    description: "Спокойная палитра Nord: стальной графит и ледяной голубой.",
    icon: "❄️",
    tag: "Арктика",
    colors: {
      bg: "#0e1319",
      panel: "#161c24",
      panel2: "#1c242f",
      panel3: "#242f3d",
      border: "rgba(136, 192, 208, 0.16)",
      text: "#eceff4",
      textDim: "#e5e9f0",
      textFaint: "#a3b8cc",
      cyan: "#88c0d0",
      indigo: "#81a1c1",
      violet: "#b48ead",
      grad: "linear-gradient(120deg, #88c0d0, #81a1c1 50%, #b48ead)",
    },
    palette: ["#88c0d0", "#81a1c1", "#b48ead", "#242f3d", "#0e1319"],
  },

  rose_gold: {
    id: "rose_gold",
    name: "Rose Gold & Velvet",
    subtitle: "Розовое золото",
    description: "Тёмный винный фон с мягким розовым золотом.",
    icon: "🌸",
    tag: "Премиум",
    colors: {
      bg: "#120911",
      panel: "#1c101b",
      panel2: "#261625",
      panel3: "#321d31",
      border: "rgba(244, 114, 182, 0.16)",
      text: "#fdf2f8",
      textDim: "#fce7f3",
      textFaint: "#e5a3c7",
      cyan: "#f472b6",
      indigo: "#fb7185",
      violet: "#c084fc",
      grad: "linear-gradient(120deg, #fbcfe8, #f472b6 50%, #fb7185)",
    },
    palette: ["#f472b6", "#fbcfe8", "#fb7185", "#321d31", "#120911"],
  },
};

export const APP_THEMES_LIST: AppTheme[] = Object.values(APP_THEMES);

export function applyAppTheme(themeKey: AppThemeKey = "wavedrift") {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const activeKey: AppThemeKey = APP_THEMES[themeKey] ? themeKey : "wavedrift";
  root.dataset.theme = activeKey;

  const t = APP_THEMES[activeKey];
  if (t) {
    root.style.setProperty("--bg", t.colors.bg);
    root.style.setProperty("--panel", t.colors.panel);
    root.style.setProperty("--panel-2", t.colors.panel2);
    root.style.setProperty("--panel-3", t.colors.panel3);
    root.style.setProperty("--border", t.colors.border);
    root.style.setProperty("--text", t.colors.text);
    root.style.setProperty("--text-dim", t.colors.textDim);
    root.style.setProperty("--text-faint", t.colors.textFaint);
    root.style.setProperty("--text-muted", t.colors.textFaint);
    root.style.setProperty("--text-secondary", t.colors.textDim);
    root.style.setProperty("--accent", t.colors.cyan);
    root.style.setProperty("--cyan", t.colors.cyan);
    root.style.setProperty("--indigo", t.colors.indigo);
    root.style.setProperty("--violet", t.colors.violet);
    root.style.setProperty("--grad", t.colors.cyan);
  }
}

export function initAppTheme() {
  if (typeof window === "undefined") return;
  let activeTheme: AppThemeKey = "wavedrift";
  try {
    const raw = appStorage.getItem("wavedrift.settings.v1");
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed.appTheme && APP_THEMES[parsed.appTheme as AppThemeKey]) {
        activeTheme = parsed.appTheme as AppThemeKey;
      }
    }
  } catch {}
  applyAppTheme(activeTheme);
}

export function cycleAppTheme(currentThemeKey?: AppThemeKey): AppThemeKey {
  const keys = Object.keys(APP_THEMES) as AppThemeKey[];
  const cur = currentThemeKey || "wavedrift";
  const idx = keys.indexOf(cur);
  const next = keys[(idx + 1) % keys.length];
  applyAppTheme(next);
  return next;
}

if (typeof window !== "undefined") {
  initAppTheme();
}

export function hexToRgba(hex: string, alpha: number): string {
  if (hex.startsWith("rgba") || hex.startsWith("rgb")) return hex;
  let c = hex.replace("#", "");
  if (c.length === 3) c = c.split("").map((x) => x + x).join("");
  const num = parseInt(c, 16);
  if (isNaN(num)) return `rgba(47, 216, 230, ${alpha})`;
  const r = (num >> 16) & 255;
  const g = (num >> 8) & 255;
  const b = num & 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export interface AppSeekbarTheme {
  id: string;
  name: string;
  bg: string;
  border: string;
  playhead: string;
  text: string;
  centerline: string;
  gradientStops: [number, string][];
  colors: AppTheme["colors"];
}

export function getAppSeekbarTheme(themeKey: AppThemeKey): AppSeekbarTheme {
  const theme = APP_THEMES[themeKey] || APP_THEMES.wavedrift;
  const c = theme.colors;

  let gradientStops: [number, string][];
  switch (themeKey) {
    case "tokyo_night":
      gradientStops = [
        [0, "#a4c2ff"],
        [0.35, "#7aa2f7"],
        [0.65, "#7aa2f7"],
        [1, "#5476c7"],
      ];
      break;
    case "emerald":
      gradientStops = [
        [0, "#34d399"],
        [0.35, "#10b981"],
        [0.65, "#10b981"],
        [1, "#047857"],
      ];
      break;
    case "amber":
      gradientStops = [
        [0, "#fde047"],
        [0.35, "#f59e0b"],
        [0.65, "#f59e0b"],
        [1, "#b45309"],
      ];
      break;
    case "crimson":
      gradientStops = [
        [0, "#fb7185"],
        [0.35, "#f43f5e"],
        [0.65, "#f43f5e"],
        [1, "#9f1239"],
      ];
      break;
    case "amethyst":
      gradientStops = [
        [0, "#e879f9"],
        [0.35, "#c084fc"],
        [0.65, "#c084fc"],
        [1, "#7e22ce"],
      ];
      break;
    case "sapphire":
      gradientStops = [
        [0, "#7dd3fc"],
        [0.35, "#38bdf8"],
        [0.65, "#38bdf8"],
        [1, "#0369a1"],
      ];
      break;
    case "obsidian":
      gradientStops = [
        [0, "#ffffff"],
        [0.35, "#e2e8f0"],
        [0.65, "#e2e8f0"],
        [1, "#94a3b8"],
      ];
      break;
    case "nordic":
      gradientStops = [
        [0, "#a3d4e2"],
        [0.35, "#88c0d0"],
        [0.65, "#88c0d0"],
        [1, "#5e81ac"],
      ];
      break;
    case "rose_gold":
      gradientStops = [
        [0, "#fbcfe8"],
        [0.35, "#f472b6"],
        [0.65, "#f472b6"],
        [1, "#be185d"],
      ];
      break;
    case "wavedrift":
    default:
      gradientStops = [
        [0, "#5ef5ff"],
        [0.35, "#2fd8e6"],
        [0.65, "#2fd8e6"],
        [1, "#148694"],
      ];
      break;
  }

  return {
    id: theme.id,
    name: theme.name,
    bg: c.bg,
    border: hexToRgba(c.cyan, 0.22),
    playhead: c.cyan,
    text: c.cyan,
    centerline: c.cyan,
    gradientStops,
    colors: c,
  };
}
