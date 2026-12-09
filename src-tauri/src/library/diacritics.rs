/// Fold Unicode diacritics / accents to their base ASCII or unaccented equivalents.
///
/// Maps ~500 Latin characters with accents, macrons, umlauts, cedillas, tildes, etc.
/// to their base letter, plus common ligatures (`ae`, `oe`, `ss`) and Cyrillic `ё` -> `е`.
pub fn fold_char(c: char) -> Option<&'static str> {
    match c {
        '\u{00C0}' | '\u{00C1}' | '\u{00C2}' | '\u{00C3}' | '\u{00C4}' | '\u{00C5}' | '\u{00E0}' | '\u{00E1}' | '\u{00E2}' | '\u{00E3}' | '\u{00E4}' | '\u{00E5}' | '\u{0100}' | '\u{0101}' | '\u{0102}' | '\u{0103}' | '\u{0104}' | '\u{0105}' | '\u{01CD}' | '\u{01CE}' | '\u{01DE}' | '\u{01DF}' | '\u{01E0}' | '\u{01E1}' | '\u{01FA}' | '\u{01FB}' | '\u{0200}' | '\u{0201}' | '\u{0202}' | '\u{0203}' | '\u{0226}' | '\u{0227}' | '\u{1E00}' | '\u{1E01}' | '\u{1EA0}' | '\u{1EA1}' | '\u{1EA2}' | '\u{1EA3}' | '\u{1EA4}' | '\u{1EA5}' | '\u{1EA6}' | '\u{1EA7}' | '\u{1EA8}' | '\u{1EA9}' | '\u{1EAA}' | '\u{1EAB}' | '\u{1EAC}' | '\u{1EAD}' | '\u{1EAE}' | '\u{1EAF}' | '\u{1EB0}' | '\u{1EB1}' | '\u{1EB2}' | '\u{1EB3}' | '\u{1EB4}' | '\u{1EB5}' | '\u{1EB6}' | '\u{1EB7}' => Some("a"),
        '\u{00E6}' | '\u{00C6}' => Some("ae"),
        '\u{1E02}' | '\u{1E03}' | '\u{1E04}' | '\u{1E05}' | '\u{1E06}' | '\u{1E07}' => Some("b"),
        '\u{00C7}' | '\u{00E7}' | '\u{0106}' | '\u{0107}' | '\u{0108}' | '\u{0109}' | '\u{010A}' | '\u{010B}' | '\u{010C}' | '\u{010D}' | '\u{1E08}' | '\u{1E09}' => Some("c"),
        '\u{010E}' | '\u{010F}' | '\u{1E0A}' | '\u{1E0B}' | '\u{1E0C}' | '\u{1E0D}' | '\u{1E0E}' | '\u{1E0F}' | '\u{1E10}' | '\u{1E11}' | '\u{1E12}' | '\u{1E13}' | '\u{0111}' | '\u{0110}' => Some("d"),
        '\u{00C8}' | '\u{00C9}' | '\u{00CA}' | '\u{00CB}' | '\u{00E8}' | '\u{00E9}' | '\u{00EA}' | '\u{00EB}' | '\u{0112}' | '\u{0113}' | '\u{0114}' | '\u{0115}' | '\u{0116}' | '\u{0117}' | '\u{0118}' | '\u{0119}' | '\u{011A}' | '\u{011B}' | '\u{0204}' | '\u{0205}' | '\u{0206}' | '\u{0207}' | '\u{0228}' | '\u{0229}' | '\u{1E14}' | '\u{1E15}' | '\u{1E16}' | '\u{1E17}' | '\u{1E18}' | '\u{1E19}' | '\u{1E1A}' | '\u{1E1B}' | '\u{1E1C}' | '\u{1E1D}' | '\u{1EB8}' | '\u{1EB9}' | '\u{1EBA}' | '\u{1EBB}' | '\u{1EBC}' | '\u{1EBD}' | '\u{1EBE}' | '\u{1EBF}' | '\u{1EC0}' | '\u{1EC1}' | '\u{1EC2}' | '\u{1EC3}' | '\u{1EC4}' | '\u{1EC5}' | '\u{1EC6}' | '\u{1EC7}' => Some("e"),
        '\u{1E1E}' | '\u{1E1F}' => Some("f"),
        '\u{011C}' | '\u{011D}' | '\u{011E}' | '\u{011F}' | '\u{0120}' | '\u{0121}' | '\u{0122}' | '\u{0123}' | '\u{01E6}' | '\u{01E7}' | '\u{01F4}' | '\u{01F5}' | '\u{1E20}' | '\u{1E21}' => Some("g"),
        '\u{0124}' | '\u{0125}' | '\u{021E}' | '\u{021F}' | '\u{1E22}' | '\u{1E23}' | '\u{1E24}' | '\u{1E25}' | '\u{1E26}' | '\u{1E27}' | '\u{1E28}' | '\u{1E29}' | '\u{1E2A}' | '\u{1E2B}' | '\u{1E96}' => Some("h"),
        '\u{00CC}' | '\u{00CD}' | '\u{00CE}' | '\u{00CF}' | '\u{00EC}' | '\u{00ED}' | '\u{00EE}' | '\u{00EF}' | '\u{0128}' | '\u{0129}' | '\u{012A}' | '\u{012B}' | '\u{012C}' | '\u{012D}' | '\u{012E}' | '\u{012F}' | '\u{0130}' | '\u{01CF}' | '\u{01D0}' | '\u{0208}' | '\u{0209}' | '\u{020A}' | '\u{020B}' | '\u{1E2C}' | '\u{1E2D}' | '\u{1E2E}' | '\u{1E2F}' | '\u{1EC8}' | '\u{1EC9}' | '\u{1ECA}' | '\u{1ECB}' => Some("i"),
        '\u{0134}' | '\u{0135}' | '\u{01F0}' => Some("j"),
        '\u{0136}' | '\u{0137}' | '\u{01E8}' | '\u{01E9}' | '\u{1E30}' | '\u{1E31}' | '\u{1E32}' | '\u{1E33}' | '\u{1E34}' | '\u{1E35}' => Some("k"),
        '\u{0139}' | '\u{013A}' | '\u{013B}' | '\u{013C}' | '\u{013D}' | '\u{013E}' | '\u{1E36}' | '\u{1E37}' | '\u{1E38}' | '\u{1E39}' | '\u{1E3A}' | '\u{1E3B}' | '\u{1E3C}' | '\u{1E3D}' | '\u{0142}' | '\u{0141}' => Some("l"),
        '\u{1E3E}' | '\u{1E3F}' | '\u{1E40}' | '\u{1E41}' | '\u{1E42}' | '\u{1E43}' => Some("m"),
        '\u{00D1}' | '\u{00F1}' | '\u{0143}' | '\u{0144}' | '\u{0145}' | '\u{0146}' | '\u{0147}' | '\u{0148}' | '\u{01F8}' | '\u{01F9}' | '\u{1E44}' | '\u{1E45}' | '\u{1E46}' | '\u{1E47}' | '\u{1E48}' | '\u{1E49}' | '\u{1E4A}' | '\u{1E4B}' => Some("n"),
        '\u{00D2}' | '\u{00D3}' | '\u{00D4}' | '\u{00D5}' | '\u{00D6}' | '\u{00F2}' | '\u{00F3}' | '\u{00F4}' | '\u{00F5}' | '\u{00F6}' | '\u{014C}' | '\u{014D}' | '\u{014E}' | '\u{014F}' | '\u{0150}' | '\u{0151}' | '\u{01A0}' | '\u{01A1}' | '\u{01D1}' | '\u{01D2}' | '\u{01EA}' | '\u{01EB}' | '\u{01EC}' | '\u{01ED}' | '\u{020C}' | '\u{020D}' | '\u{020E}' | '\u{020F}' | '\u{022A}' | '\u{022B}' | '\u{022C}' | '\u{022D}' | '\u{022E}' | '\u{022F}' | '\u{0230}' | '\u{0231}' | '\u{1E4C}' | '\u{1E4D}' | '\u{1E4E}' | '\u{1E4F}' | '\u{1E50}' | '\u{1E51}' | '\u{1E52}' | '\u{1E53}' | '\u{1ECC}' | '\u{1ECD}' | '\u{1ECE}' | '\u{1ECF}' | '\u{1ED0}' | '\u{1ED1}' | '\u{1ED2}' | '\u{1ED3}' | '\u{1ED4}' | '\u{1ED5}' | '\u{1ED6}' | '\u{1ED7}' | '\u{1ED8}' | '\u{1ED9}' | '\u{1EDA}' | '\u{1EDB}' | '\u{1EDC}' | '\u{1EDD}' | '\u{1EDE}' | '\u{1EDF}' | '\u{1EE0}' | '\u{1EE1}' | '\u{1EE2}' | '\u{1EE3}' | '\u{00F8}' | '\u{00D8}' => Some("o"),
        '\u{0153}' | '\u{0152}' => Some("oe"),
        '\u{1E54}' | '\u{1E55}' | '\u{1E56}' | '\u{1E57}' => Some("p"),
        '\u{0154}' | '\u{0155}' | '\u{0156}' | '\u{0157}' | '\u{0158}' | '\u{0159}' | '\u{0210}' | '\u{0211}' | '\u{0212}' | '\u{0213}' | '\u{1E58}' | '\u{1E59}' | '\u{1E5A}' | '\u{1E5B}' | '\u{1E5C}' | '\u{1E5D}' | '\u{1E5E}' | '\u{1E5F}' => Some("r"),
        '\u{015A}' | '\u{015B}' | '\u{015C}' | '\u{015D}' | '\u{015E}' | '\u{015F}' | '\u{0160}' | '\u{0161}' | '\u{0218}' | '\u{0219}' | '\u{1E60}' | '\u{1E61}' | '\u{1E62}' | '\u{1E63}' | '\u{1E64}' | '\u{1E65}' | '\u{1E66}' | '\u{1E67}' | '\u{1E68}' | '\u{1E69}' => Some("s"),
        '\u{00DF}' => Some("ss"),
        '\u{0162}' | '\u{0163}' | '\u{0164}' | '\u{0165}' | '\u{021A}' | '\u{021B}' | '\u{1E6A}' | '\u{1E6B}' | '\u{1E6C}' | '\u{1E6D}' | '\u{1E6E}' | '\u{1E6F}' | '\u{1E70}' | '\u{1E71}' | '\u{1E97}' => Some("t"),
        '\u{00FE}' | '\u{00DE}' => Some("th"),
        '\u{00D9}' | '\u{00DA}' | '\u{00DB}' | '\u{00DC}' | '\u{00F9}' | '\u{00FA}' | '\u{00FB}' | '\u{00FC}' | '\u{0168}' | '\u{0169}' | '\u{016A}' | '\u{016B}' | '\u{016C}' | '\u{016D}' | '\u{016E}' | '\u{016F}' | '\u{0170}' | '\u{0171}' | '\u{0172}' | '\u{0173}' | '\u{01AF}' | '\u{01B0}' | '\u{01D3}' | '\u{01D4}' | '\u{01D5}' | '\u{01D6}' | '\u{01D7}' | '\u{01D8}' | '\u{01D9}' | '\u{01DA}' | '\u{01DB}' | '\u{01DC}' | '\u{0214}' | '\u{0215}' | '\u{0216}' | '\u{0217}' | '\u{1E72}' | '\u{1E73}' | '\u{1E74}' | '\u{1E75}' | '\u{1E76}' | '\u{1E77}' | '\u{1E78}' | '\u{1E79}' | '\u{1E7A}' | '\u{1E7B}' | '\u{1EE4}' | '\u{1EE5}' | '\u{1EE6}' | '\u{1EE7}' | '\u{1EE8}' | '\u{1EE9}' | '\u{1EEA}' | '\u{1EEB}' | '\u{1EEC}' | '\u{1EED}' | '\u{1EEE}' | '\u{1EEF}' | '\u{1EF0}' | '\u{1EF1}' => Some("u"),
        '\u{1E7C}' | '\u{1E7D}' | '\u{1E7E}' | '\u{1E7F}' => Some("v"),
        '\u{0174}' | '\u{0175}' | '\u{1E80}' | '\u{1E81}' | '\u{1E82}' | '\u{1E83}' | '\u{1E84}' | '\u{1E85}' | '\u{1E86}' | '\u{1E87}' | '\u{1E88}' | '\u{1E89}' | '\u{1E98}' => Some("w"),
        '\u{1E8A}' | '\u{1E8B}' | '\u{1E8C}' | '\u{1E8D}' => Some("x"),
        '\u{00DD}' | '\u{00FD}' | '\u{00FF}' | '\u{0176}' | '\u{0177}' | '\u{0178}' | '\u{0232}' | '\u{0233}' | '\u{1E8E}' | '\u{1E8F}' | '\u{1E99}' | '\u{1EF2}' | '\u{1EF3}' | '\u{1EF4}' | '\u{1EF5}' | '\u{1EF6}' | '\u{1EF7}' | '\u{1EF8}' | '\u{1EF9}' => Some("y"),
        '\u{0179}' | '\u{017A}' | '\u{017B}' | '\u{017C}' | '\u{017D}' | '\u{017E}' | '\u{1E90}' | '\u{1E91}' | '\u{1E92}' | '\u{1E93}' | '\u{1E94}' | '\u{1E95}' => Some("z"),
        '\u{0451}' | '\u{0401}' => Some("е"),
        _ => None,
    }
}

/// Folds all diacritical marks in a string and lowercases it.
pub fn fold_diacritics(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        if let Some(repl) = fold_char(c) {
            out.push_str(repl);
        } else {
            for lc in c.to_lowercase() {
                out.push(lc);
            }
        }
    }
    out
}

/// Tokenizes a user's search query into individual search tokens.
///
/// 1. Folds diacritics / accents (`NO KĀI` -> `no kai`, `Sigur Rós` -> `sigur ros`).
/// 2. Splits on whitespace and word delimiters (-, _, /, \, |, comma, quotes, parentheses).
/// 3. Trims punctuation and drops empty tokens.
pub fn tokenize_search_query(query: &str) -> Vec<String> {
    let folded = fold_diacritics(query);
    folded
        .split(|c: char| {
            c.is_whitespace()
                || matches!(
                    c,
                    '-' | '_' | '/' | '\\' | '|' | ',' | ';' | ':' | '(' | ')' | '[' | ']' | '{' | '}' | '"' | '\''
                )
        })
        .filter_map(|part| {
            let trimmed = part.trim();
            if !trimmed.is_empty() {
                Some(trimmed.to_string())
            } else {
                None
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_fold_diacritics() {
        assert_eq!(fold_diacritics("NO KĀI"), "no kai");
        assert_eq!(fold_diacritics("NO KÃI"), "no kai");
        assert_eq!(fold_diacritics("no kai"), "no kai");
        assert_eq!(fold_diacritics("Sigur Rós"), "sigur ros");
        assert_eq!(fold_diacritics("Mötley Crüe"), "motley crue");
        assert_eq!(fold_diacritics("Beyoncé"), "beyonce");
        assert_eq!(fold_diacritics("Dvořák"), "dvorak");
        assert_eq!(fold_diacritics("Møller"), "moller");
        assert_eq!(fold_diacritics("Ёлка"), "елка");
        assert_eq!(fold_diacritics("Кино"), "кино");
        assert_eq!(fold_diacritics("Чайковский"), "чайковский");
    }

    #[test]
    fn test_tokenize_search_query() {
        assert_eq!(tokenize_search_query("NO KĀI"), vec!["no", "kai"]);
        assert_eq!(tokenize_search_query("MXZI - NO KĀI (Slowed)"), vec!["mxzi", "no", "kai", "slowed"]);
        assert_eq!(tokenize_search_query("AC/DC"), vec!["ac", "dc"]);
        assert_eq!(tokenize_search_query("  ---  "), Vec::<String>::new());
    }
}

