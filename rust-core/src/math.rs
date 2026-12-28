use crate::classify::format_number_grouped;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MathResult {
    pub expression: String,
    pub value: f64,
    pub formatted: String,
}

struct Parser<'a> {
    bytes: &'a [u8],
    pos: usize,
    saw_operator: bool,
}

impl<'a> Parser<'a> {
    fn new(input: &'a str) -> Self {
        Self {
            bytes: input.as_bytes(),
            pos: 0,
            saw_operator: false,
        }
    }

    fn skip_ws(&mut self) {
        while self.pos < self.bytes.len() && self.bytes[self.pos].is_ascii_whitespace() {
            self.pos += 1;
        }
    }

    fn peek(&mut self) -> Option<u8> {
        self.skip_ws();
        self.bytes.get(self.pos).copied()
    }

    fn parse_expr(&mut self) -> Option<f64> {
        let mut lhs = self.parse_term()?;
        while let Some(op) = self.peek() {
            match op {
                b'+' | b'-' => {
                    self.pos += 1;
                    self.saw_operator = true;
                    let rhs = self.parse_term()?;
                    lhs = if op == b'+' { lhs + rhs } else { lhs - rhs };
                }
                _ => break,
            }
        }
        Some(lhs)
    }

    fn parse_term(&mut self) -> Option<f64> {
        let mut lhs = self.parse_power()?;
        while let Some(op) = self.peek() {
            match op {
                b'*' | b'/' | b'%' => {
                    self.pos += 1;
                    self.saw_operator = true;
                    let rhs = self.parse_power()?;
                    if op == b'*' {
                        lhs *= rhs;
                    } else if op == b'/' {
                        if rhs == 0.0 {
                            return None;
                        }
                        lhs /= rhs;
                    } else {
                        if rhs == 0.0 {
                            return None;
                        }
                        lhs %= rhs;
                    }
                }
                _ => break,
            }
        }
        Some(lhs)
    }

    fn parse_power(&mut self) -> Option<f64> {
        let base = self.parse_unary()?;
        if let Some(b'^') = self.peek() {
            self.pos += 1;
            self.saw_operator = true;
            let exp = self.parse_power()?; // right-associative
            let res = base.powf(exp);
            if !res.is_finite() {
                return None;
            }
            return Some(res);
        }
        Some(base)
    }

    fn parse_unary(&mut self) -> Option<f64> {
        match self.peek()? {
            b'+' => {
                self.pos += 1;
                self.parse_unary()
            }
            b'-' => {
                self.pos += 1;
                Some(-self.parse_unary()?)
            }
            _ => self.parse_primary(),
        }
    }

    fn parse_primary(&mut self) -> Option<f64> {
        match self.peek()? {
            b'(' => {
                self.pos += 1;
                let val = self.parse_expr()?;
                if self.peek() != Some(b')') {
                    return None;
                }
                self.pos += 1;
                Some(val)
            }
            b'0'..=b'9' | b'.' => {
                let start = self.pos;
                let mut dot_seen = false;
                while self.pos < self.bytes.len() {
                    let b = self.bytes[self.pos];
                    if b.is_ascii_digit() {
                        self.pos += 1;
                    } else if b == b'.' && !dot_seen {
                        dot_seen = true;
                        self.pos += 1;
                    } else {
                        break;
                    }
                }
                let s = std::str::from_utf8(&self.bytes[start..self.pos]).ok()?;
                let val: f64 = s.parse().ok()?;
                if val.is_finite() {
                    Some(val)
                } else {
                    None
                }
            }
            _ => None,
        }
    }
}

/// Safe recursive-descent math evaluator (replaces unsafe `new Function()`).
/// Rejects phone numbers (`+62...`), plain numbers with no binary operator, dates (`2026-12-28`? handled conservatively), etc.
pub fn evaluate_math(text: &str) -> Option<MathResult> {
    let trimmed = text.trim();
    if trimmed.is_empty() || trimmed.len() > 120 {
        return None;
    }
    // Reject phone numbers starting with '+'
    if trimmed.starts_with('+') {
        return None;
    }
    // Replace common unicode math symbols
    let normalized = trimmed
        .replace('×', "*")
        .replace('÷', "/")
        .replace('−', "-")
        .replace('–', "-");

    // Must contain only valid math characters
    if !normalized
        .bytes()
        .all(|b| b.is_ascii_digit() || matches!(b, b' ' | b'.' | b'+' | b'-' | b'*' | b'/' | b'^' | b'%' | b'(' | b')'))
    {
        return None;
    }

    // Reject ISO-like dates such as "2026-12-28"
    let parts: Vec<&str> = normalized.split('-').collect();
    if parts.len() == 3
        && parts[0].trim().len() == 4
        && parts[1].trim().len() <= 2
        && parts[2].trim().len() <= 2
        && parts.iter().all(|p| !p.trim().is_empty() && p.trim().bytes().all(|b| b.is_ascii_digit()))
    {
        return None;
    }

    let mut parser = Parser::new(&normalized);
    let val = parser.parse_expr()?;
    parser.skip_ws();
    if parser.pos != parser.bytes.len() || !parser.saw_operator || !val.is_finite() {
        return None;
    }

    let rounded = (val * 10_000.0).round() / 10_000.0;
    let formatted = format_number_grouped(rounded, 4);
    Some(MathResult {
        expression: trimmed.to_string(),
        value: rounded,
        formatted,
    })
}
