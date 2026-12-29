// Which bytes of a file are here: sorted, apart from each other, `[start, end)`.

#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Serialize)]
pub struct Ranges(Vec<(u64, u64)>);

impl Ranges {
    /// Out of a file: only what `add` could have made, within `len`.
    pub fn parse(v: &serde_json::Value, len: u64) -> Option<Ranges> {
        let mut out = Ranges::default();
        let mut last = None;
        for r in v.as_array()? {
            let r = r.as_array().filter(|r| r.len() == 2)?;
            let (a, b) = (r[0].as_u64()?, r[1].as_u64()?);
            if a >= b || b > len || last.is_some_and(|l| a <= l) {
                return None;
            }
            last = Some(b);
            out.0.push((a, b));
        }
        Some(out)
    }

    pub fn add(&mut self, a: u64, b: u64) {
        if a >= b {
            return;
        }
        let (mut a, mut b) = (a, b);
        self.0.retain(|&(s, e)| {
            let apart = e < a || s > b;
            if !apart {
                (a, b) = (a.min(s), b.max(e));
            }
            apart
        });
        let at = self.0.partition_point(|r| r.0 < a);
        self.0.insert(at, (a, b));
    }

    pub fn sum(&self) -> u64 {
        self.0.iter().map(|(a, b)| b - a).sum()
    }

    /// How far the bytes go on without a gap from `at`; `at` itself when there is none.
    pub fn until(&self, at: u64) -> u64 {
        let r = self.0.iter().find(|(a, b)| (*a..*b).contains(&at));
        r.map_or(at, |r| r.1)
    }

    /// The first byte from `at` on that is not here, and where the next that is begins (or the end).
    pub fn gap(&self, at: u64, len: u64) -> Option<(u64, u64)> {
        let from = self.until(at);
        let next = self.0.iter().map(|r| r.0).find(|a| *a > from);
        (from < len).then(|| (from, next.unwrap_or(len)))
    }

    pub fn list(&self) -> &[(u64, u64)] {
        &self.0
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn they_join_and_stay_in_order() {
        let mut r = Ranges::default();
        for (a, b) in [(10, 20), (30, 40), (0, 5), (20, 25), (7, 7)] {
            r.add(a, b);
        }
        assert_eq!(r.list(), [(0, 5), (10, 25), (30, 40)]);
        assert_eq!(r.sum(), 30);
        assert_eq!((r.until(12), r.until(25), r.until(6)), (25, 25, 6));
        assert_eq!(r.gap(0, 50), Some((5, 10)));
        assert_eq!(r.gap(12, 50), Some((25, 30)));
        assert_eq!(r.gap(30, 50), Some((40, 50)));
        assert_eq!(r.gap(30, 40), None);
        r.add(4, 31);
        assert_eq!(r.list(), [(0, 40)]);
    }

    #[test]
    fn a_file_says_only_what_can_be() {
        let ok = json!([[0, 5], [6, 9]]);
        assert_eq!(Ranges::parse(&ok, 9).unwrap().sum(), 8);
        assert_eq!(Ranges::parse(&json!([]), 9), Some(Ranges::default()));
        for bad in [
            json!([[0, 5], [5, 9]]),
            json!([[5, 5]]),
            json!([[6, 9], [0, 5]]),
            json!([[0, 10]]),
            json!([[0]]),
            json!(5),
            json!([[0, -1]]),
        ] {
            assert_eq!(Ranges::parse(&bad, 9), None, "{bad}");
        }
    }
}
