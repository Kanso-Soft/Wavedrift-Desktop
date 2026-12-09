use std::sync::atomic::{AtomicU8, Ordering};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum AppLang {
    En = 0,
    Uk = 1,
    Ru = 2,
}

static CURRENT_LANG: AtomicU8 = AtomicU8::new(AppLang::En as u8);

pub fn parse_lang(raw: &str) -> AppLang {
    match raw.trim().to_ascii_lowercase().as_str() {
        "uk" | "ua" | "uk-ua" => AppLang::Uk,
        "ru" | "ru-ru" => AppLang::Ru,
        _ => AppLang::En,
    }
}

pub fn current_lang() -> AppLang {
    match CURRENT_LANG.load(Ordering::Relaxed) {
        1 => AppLang::Uk,
        2 => AppLang::Ru,
        _ => AppLang::En,
    }
}

pub fn set_lang(lang: AppLang) {
    CURRENT_LANG.store(lang as u8, Ordering::Relaxed);
}

#[inline]
pub fn tr3<'a>(en: &'a str, uk: &'a str, ru: &'a str) -> &'a str {
    match current_lang() {
        AppLang::En => en,
        AppLang::Uk => uk,
        AppLang::Ru => ru,
    }
}

pub fn init_from_db(conn: &rusqlite::Connection) {
    for key in ["kv:wavedrift.language.v1", "wavedrift.language.v1"] {
        if let Ok(val) = conn.query_row(
            "SELECT value FROM ui_state WHERE key = ?1",
            [key],
            |r| r.get::<_, String>(0),
        ) {
            if !val.trim().is_empty() {
                set_lang(parse_lang(&val));
                return;
            }
        }
    }

    for key in ["kv:wavedrift.settings.v1", "wavedrift.settings.v1"] {
        if let Ok(raw) = conn.query_row(
            "SELECT value FROM ui_state WHERE key = ?1",
            [key],
            |r| r.get::<_, String>(0),
        ) {
            if let Ok(json) = serde_json::from_str::<serde_json::Value>(&raw) {
                if let Some(lang_str) = json.get("language").and_then(|v| v.as_str()) {
                    if !lang_str.trim().is_empty() {
                        set_lang(parse_lang(lang_str));
                        return;
                    }
                }
            }
        }
    }

    set_lang(AppLang::En);
}

#[tauri::command]
pub fn set_app_language(lang: String) -> Result<(), String> {
    let parsed = parse_lang(&lang);
    set_lang(parsed);
    crate::app::tray::update_language();
    crate::app::thumbbar::update_language();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_lang_supports_all_three_and_defaults_to_en() {
        assert_eq!(parse_lang("en"), AppLang::En);
        assert_eq!(parse_lang("uk"), AppLang::Uk);
        assert_eq!(parse_lang("ru"), AppLang::Ru);
        assert_eq!(parse_lang(""), AppLang::En);
        assert_eq!(parse_lang("de"), AppLang::En);
    }

    #[test]
    fn init_from_db_respects_saved_language_and_defaults_to_en() {
        let conn = rusqlite::Connection::open_in_memory().expect("in-memory sqlite");
        conn.execute(
            "CREATE TABLE ui_state (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
            [],
        )
        .expect("create table");

        // Fresh DB -> strictly English
        init_from_db(&conn);
        assert_eq!(current_lang(), AppLang::En);

        // Saved settings fallback -> Ukrainian
        conn.execute(
            "INSERT INTO ui_state (key, value) VALUES ('kv:wavedrift.settings.v1', ?1)",
            [r#"{"language":"uk"}"#],
        )
        .expect("insert settings");
        init_from_db(&conn);
        assert_eq!(current_lang(), AppLang::Uk);

        // Explicit language key overrides settings -> Russian
        conn.execute(
            "INSERT INTO ui_state (key, value) VALUES ('kv:wavedrift.language.v1', 'ru')",
            [],
        )
        .expect("insert direct lang");
        init_from_db(&conn);
        assert_eq!(current_lang(), AppLang::Ru);

        // Restore default En so other tests aren't affected
        set_lang(AppLang::En);
    }

    #[test]
    fn tr3_selects_matching_variant() {
        let prev = current_lang();
        set_lang(AppLang::En);
        assert_eq!(tr3("Hello", "Привіт", "Привет"), "Hello");
        set_lang(AppLang::Uk);
        assert_eq!(tr3("Hello", "Привіт", "Привет"), "Привіт");
        set_lang(AppLang::Ru);
        assert_eq!(tr3("Hello", "Привіт", "Привет"), "Привет");
        set_lang(prev);
    }
}
