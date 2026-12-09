use serde::{Deserialize, Serialize};
use crate::audio::RepeatMode;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PlaybackOrder {
    Default,
    RepeatPlaylist,
    RepeatTrack,
    Shuffle,
    Random,
}

/// Tiny dependency-free PRNG (splitmix64) — shuffling a play queue has no
/// need for `rand`'s API-version churn or crypto-grade quality, and this
/// sidesteps depending on whichever `rand` major version happens to be
/// pulled in transitively by something else in the tree.
struct SmallRng(u64);
impl SmallRng {
    fn new() -> Self {
        let seed = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos() as u64)
            .unwrap_or(0x9E37_79B9_7F4A_7C15);
        Self(seed ^ 0x9E37_79B9_7F4A_7C15)
    }
    fn next_u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }
    fn below(&mut self, n: usize) -> usize {
        if n == 0 {
            0
        } else {
            (self.next_u64() % n as u64) as usize
        }
    }
}

fn shuffled_order(len: usize) -> Vec<usize> {
    let mut order: Vec<usize> = (0..len).collect();
    let mut rng = SmallRng::new();
    for i in (1..order.len()).rev() {
        let j = rng.below(i + 1);
        order.swap(i, j);
    }
    order
}

/// Which track plays next. Pure and unit-testable on purpose.
pub struct Queue {
    /// Explicitly queued tracks by the user (Right-click -> Add to queue)
    pub explicit_queue: Vec<i64>,
    /// Currently playing explicit track (if any), preserving self.pos
    pub current_explicit: Option<i64>,
    /// The current playlist / view track IDs
    pub items: Vec<i64>,
    pub order: Vec<usize>,
    pub pos: Option<usize>,
    pub repeat: RepeatMode,
    pub shuffle: bool,
    /// Stop playback immediately once the currently playing track finishes
    pub stop_after_current: bool,
    /// Whether to automatically advance to the next track on track finish
    pub auto_advance: bool,
}

impl Default for Queue {
    fn default() -> Self {
        Self {
            explicit_queue: Vec::new(),
            current_explicit: None,
            items: Vec::new(),
            order: Vec::new(),
            pos: None,
            repeat: RepeatMode::Off,
            shuffle: false,
            stop_after_current: false,
            auto_advance: true,
        }
    }
}

impl Queue {
    pub fn playback_order(&self) -> PlaybackOrder {
        if self.shuffle {
            PlaybackOrder::Shuffle
        } else {
            match self.repeat {
                RepeatMode::Off => PlaybackOrder::Default,
                RepeatMode::All => PlaybackOrder::RepeatPlaylist,
                RepeatMode::One => PlaybackOrder::RepeatTrack,
            }
        }
    }

    pub fn set_playback_order(&mut self, order: PlaybackOrder) {
        match order {
            PlaybackOrder::Default => {
                self.repeat = RepeatMode::Off;
                self.set_shuffle(false);
            }
            PlaybackOrder::RepeatPlaylist => {
                self.repeat = RepeatMode::All;
                self.set_shuffle(false);
            }
            PlaybackOrder::RepeatTrack => {
                self.repeat = RepeatMode::One;
                self.set_shuffle(false);
            }
            PlaybackOrder::Shuffle | PlaybackOrder::Random => {
                self.repeat = RepeatMode::All;
                self.set_shuffle(true);
            }
        }
    }
    pub fn set_items(&mut self, items: Vec<i64>, start_at: Option<i64>) {
        self.current_explicit = None;
        self.items = items;
        self.rebuild_order();
        self.pos = start_at.and_then(|id| self.select_index(id));
    }

    fn rebuild_order(&mut self) {
        self.order = if self.shuffle { shuffled_order(self.items.len()) } else { (0..self.items.len()).collect() };
    }

    fn select_index(&self, track_id: i64) -> Option<usize> {
        let item_idx = self.items.iter().position(|&x| x == track_id)?;
        self.order.iter().position(|&oi| oi == item_idx)
    }

    pub fn set_shuffle(&mut self, on: bool) {
        if on == self.shuffle {
            return;
        }
        let playing = self.current();
        self.shuffle = on;
        self.rebuild_order();
        // best-effort: keep whatever's currently playing at the same
        // logical position after reshuffling, rather than jumping tracks
        // out from under the user just because they toggled shuffle
        self.pos = playing.and_then(|id| self.select_index(id));
    }

    pub fn current(&self) -> Option<i64> {
        if let Some(id) = self.current_explicit {
            return Some(id);
        }
        let idx = *self.order.get(self.pos?)?;
        self.items.get(idx).copied()
    }

    pub fn select(&mut self, track_id: i64) -> Option<i64> {
        self.current_explicit = None;
        self.pos = self.select_index(track_id);
        self.current()
    }

    /// User explicit queue management (lightweight priority queue)
    pub fn add_explicit(&mut self, ids: &[i64]) {
        self.explicit_queue.extend_from_slice(ids);
    }

    pub fn remove_explicit(&mut self, idx: usize) {
        if idx < self.explicit_queue.len() {
            self.explicit_queue.remove(idx);
        }
    }

    pub fn clear_explicit(&mut self) {
        self.explicit_queue.clear();
        self.current_explicit = None;
    }

    pub fn move_explicit(&mut self, from: usize, to: usize) {
        let len = self.explicit_queue.len();
        if from >= len || to >= len || from == to {
            return;
        }
        let item = self.explicit_queue.remove(from);
        self.explicit_queue.insert(to, item);
    }

    pub fn peek_playlist_upcoming(&self, max_count: usize) -> Vec<i64> {
        if max_count == 0 || self.order.is_empty() {
            return Vec::new();
        }
        let len = self.order.len();
        let start_p = self.pos.map(|p| p + 1).unwrap_or(0);
        let mut out = Vec::with_capacity(max_count);
        for i in 0..max_count {
            let p = start_p + i;
            let resolved_p = if p >= len {
                if self.repeat == RepeatMode::All {
                    p % len
                } else {
                    break;
                }
            } else {
                p
            };
            if let Some(&item_idx) = self.order.get(resolved_p) {
                if let Some(&id) = self.items.get(item_idx) {
                    out.push(id);
                }
            }
        }
        out
    }

    /// "Add to queue" fallback for items
    #[allow(dead_code)]
    pub fn add_end(&mut self, ids: &[i64]) {
        let start = self.items.len();
        self.items.extend_from_slice(ids);
        self.order.extend(start..self.items.len());
    }

    #[allow(dead_code)]
    pub fn remove_at_item_index(&mut self, item_idx: usize) {
        if item_idx >= self.items.len() {
            return;
        }
        let playing = self.current();
        self.items.remove(item_idx);
        self.order = self
            .order
            .iter()
            .filter(|&&oi| oi != item_idx)
            .map(|&oi| if oi > item_idx { oi - 1 } else { oi })
            .collect();
        self.pos = playing.and_then(|id| self.select_index(id));
    }

    #[allow(dead_code)]
    pub fn clear_upcoming(&mut self) {
        self.clear_explicit();
        match self.current() {
            Some(id) => {
                self.items = vec![id];
                self.order = vec![0];
                self.pos = Some(0);
            }
            None => {
                self.items.clear();
                self.order.clear();
                self.pos = None;
            }
        }
    }

    pub fn next(&mut self) -> Option<i64> {
        if self.stop_after_current {
            self.stop_after_current = false;
            return None;
        }
        if !self.auto_advance {
            return None;
        }
        if self.repeat == RepeatMode::One {
            return self.current();
        }
        self.skip_next()
    }

    /// Looks ahead at what track plays next without advancing the queue cursor.
    pub fn peek_next(&self) -> Option<i64> {
        if self.stop_after_current || !self.auto_advance {
            return None;
        }
        if self.repeat == RepeatMode::One {
            return self.current();
        }

        // 1. If user explicitly queued tracks, the first queued track plays next
        if let Some(&next_queued) = self.explicit_queue.first() {
            return Some(next_queued);
        }

        // 2. Otherwise, look ahead sequentially in the playlist
        let len = self.order.len();
        if len == 0 {
            return None;
        }

        let p = self.pos.map(|p| p + 1).unwrap_or(0);
        if p >= len {
            if self.repeat == RepeatMode::All {
                let first_idx = *self.order.first()?;
                self.items.get(first_idx).copied()
            } else {
                None
            }
        } else {
            let item_idx = *self.order.get(p)?;
            self.items.get(item_idx).copied()
        }
    }

    /// Looks ahead at upcoming tracks in playback order (up to `max_count` tracks)
    /// without advancing the queue cursor. Includes user's explicit queue followed
    /// by upcoming playlist tracks.
    pub fn peek_upcoming(&self, max_count: usize) -> Vec<i64> {
        if max_count == 0 {
            return Vec::new();
        }
        let mut upcoming = Vec::with_capacity(max_count);

        // 1. Explicit queue tracks first
        for &id in &self.explicit_queue {
            if upcoming.len() >= max_count {
                return upcoming;
            }
            if !upcoming.contains(&id) {
                upcoming.push(id);
            }
        }

        let len = self.order.len();
        if len == 0 {
            return upcoming;
        }

        let start_p = self.pos.map(|p| p + 1).unwrap_or(0);
        let count_to_take = max_count.saturating_sub(upcoming.len());

        for i in 0..count_to_take {
            let p = start_p + i;
            if p >= len {
                if self.repeat == RepeatMode::All {
                    let wrapped_p = p % len;
                    if let Some(&item_idx) = self.order.get(wrapped_p) {
                        if let Some(&id) = self.items.get(item_idx) {
                            if !upcoming.contains(&id) {
                                upcoming.push(id);
                            }
                        }
                    }
                } else {
                    break;
                }
            } else if let Some(&item_idx) = self.order.get(p) {
                if let Some(&id) = self.items.get(item_idx) {
                    if !upcoming.contains(&id) {
                        upcoming.push(id);
                    }
                }
            }
        }

        upcoming
    }

    /// Looks at what track was previous in sequence without mutating cursor.
    pub fn peek_prev(&self) -> Option<i64> {
        let len = self.order.len();
        if len == 0 {
            return None;
        }
        let p = self.pos.unwrap_or(0);
        if p == 0 {
            if self.repeat == RepeatMode::All {
                let idx = *self.order.get(len - 1)?;
                self.items.get(idx).copied()
            } else {
                None
            }
        } else {
            let idx = *self.order.get(p - 1)?;
            self.items.get(idx).copied()
        }
    }

    /// Skips to the next track manually (ignoring RepeatMode::One, as expected when
    /// the user explicitly clicks Next / Forward).
    pub fn skip_next(&mut self) -> Option<i64> {
        self.stop_after_current = false;

        // 1. If user explicitly queued tracks, pop and play the next queued track!
        // Notice: we do NOT mutate self.pos so that the underlying playlist
        // cursor is preserved and continues where it left off.
        if !self.explicit_queue.is_empty() {
            let next_queued = self.explicit_queue.remove(0);
            self.current_explicit = Some(next_queued);
            return Some(next_queued);
        }

        self.current_explicit = None;

        // 2. Otherwise, cleanly advance sequentially to the next track in the playlist
        let len = self.order.len();
        if len == 0 {
            return None;
        }
        let p = self.pos.map(|p| p + 1).unwrap_or(0);
        if p >= len {
            if self.repeat == RepeatMode::All {
                // reshuffle on each loop-around if shuffle is enabled
                if self.shuffle {
                    self.rebuild_order();
                }
                self.pos = Some(0);
            } else {
                self.pos = None;
                return None;
            }
        } else {
            self.pos = Some(p);
        }
        self.current()
    }

    pub fn prev(&mut self) -> Option<i64> {
        self.stop_after_current = false;
        self.current_explicit = None;
        let len = self.order.len();
        if len == 0 {
            return None;
        }
        let p = self.pos.unwrap_or(0);
        if p == 0 {
            if self.repeat == RepeatMode::All {
                self.pos = Some(len - 1);
            } else {
                self.pos = Some(0);
            }
        } else {
            self.pos = Some(p - 1);
        }
        self.current()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seq(n: i64) -> Queue {
        let mut q = Queue::default();
        q.set_items((1..=n).collect(), Some(1));
        q
    }

    #[test]
    fn next_advances_and_stops_at_end_when_repeat_off() {
        let mut q = seq(3);
        assert_eq!(q.next(), Some(2));
        assert_eq!(q.next(), Some(3));
        assert_eq!(q.next(), None);
    }

    #[test]
    fn next_wraps_when_repeat_all() {
        let mut q = seq(3);
        q.repeat = RepeatMode::All;
        q.pos = Some(2);
        assert_eq!(q.next(), Some(1)); // wrapped to position 0 in a freshly (re)built identity order
    }

    #[test]
    fn next_replays_same_when_repeat_one() {
        let mut q = seq(3);
        q.pos = Some(1);
        q.repeat = RepeatMode::One;
        assert_eq!(q.next(), Some(2));
        assert_eq!(q.pos, Some(1));
    }

    #[test]
    fn prev_stays_at_start_when_repeat_off() {
        let mut q = seq(3);
        assert_eq!(q.prev(), Some(1));
    }

    #[test]
    fn prev_wraps_from_start_when_repeat_all() {
        let mut q = seq(3);
        q.repeat = RepeatMode::All;
        assert_eq!(q.prev(), Some(3));
    }

    #[test]
    fn empty_queue_returns_none() {
        let mut q = Queue::default();
        assert_eq!(q.next(), None);
        assert_eq!(q.prev(), None);
    }

    #[test]
    fn shuffle_order_is_a_permutation_of_items() {
        let mut q = seq(20);
        q.set_shuffle(true);
        let mut sorted_order = q.order.clone();
        sorted_order.sort();
        assert_eq!(sorted_order, (0..20).collect::<Vec<_>>());
    }

    #[test]
    fn shuffle_keeps_current_track_playing() {
        let mut q = seq(10);
        q.select(5);
        q.set_shuffle(true);
        assert_eq!(q.current(), Some(5));
    }

    #[test]
    fn unshuffle_restores_identity_order() {
        let mut q = seq(5);
        q.set_shuffle(true);
        q.set_shuffle(false);
        assert_eq!(q.order, vec![0, 1, 2, 3, 4]);
    }

    #[test]
    fn add_end_appends_and_keeps_current_playing() {
        let mut q = seq(3);
        q.add_end(&[100, 101]);
        assert_eq!(q.items, vec![1, 2, 3, 100, 101]);
        assert_eq!(q.current(), Some(1));
        assert_eq!(q.next(), Some(2));
    }

    #[test]
    fn remove_at_item_index_keeps_current_playing() {
        let mut q = seq(4);
        q.select(3);
        q.remove_at_item_index(0); // removes track 1, which isn't playing
        assert_eq!(q.items, vec![2, 3, 4]);
        assert_eq!(q.current(), Some(3));
    }

    #[test]
    fn remove_at_item_index_of_playing_track_clears_position() {
        let mut q = seq(3);
        q.select(2);
        q.remove_at_item_index(1); // removes track 2, which IS playing
        assert_eq!(q.current(), None);
    }

    #[test]
    fn clear_upcoming_keeps_only_current_track() {
        let mut q = seq(5);
        q.select(3);
        q.clear_upcoming();
        assert_eq!(q.items, vec![3]);
        assert_eq!(q.current(), Some(3));
        assert_eq!(q.next(), None);
    }

    #[test]
    fn explicit_queue_takes_priority_over_sequential() {
        let mut q = seq(3);
        q.add_explicit(&[99]);
        q.add_explicit(&[100]);
        assert_eq!(q.next(), Some(99));
        assert_eq!(q.next(), Some(100));
        assert_eq!(q.next(), Some(2));
        assert_eq!(q.next(), Some(3));
        assert_eq!(q.next(), None);
    }

    #[test]
    fn explicit_queue_does_not_corrupt_playlist_cursor() {
        // Playing track 1 out of [1, 2, 3, 4]
        let mut q = seq(4);
        assert_eq!(q.current(), Some(1));
        // User explicitly queues track 4 to play next
        q.add_explicit(&[4]);
        // Next should play the requested track 4
        assert_eq!(q.next(), Some(4));
        assert_eq!(q.current(), Some(4));
        // When track 4 finishes, it should return to track 2, NOT jump to end of playlist!
        assert_eq!(q.next(), Some(2));
        assert_eq!(q.current(), Some(2));
        assert_eq!(q.next(), Some(3));
        assert_eq!(q.next(), Some(4));
        assert_eq!(q.next(), None);
    }

    #[test]
    fn test_peek_next_sequential_and_boundaries() {
        let mut q = seq(3);
        assert_eq!(q.current(), Some(1));
        assert_eq!(q.peek_next(), Some(2));
        assert_eq!(q.next(), Some(2));
        assert_eq!(q.peek_next(), Some(3));
        assert_eq!(q.next(), Some(3));
        // At end with repeat off
        assert_eq!(q.peek_next(), None);
        assert_eq!(q.next(), None);

        // With repeat all
        q.repeat = RepeatMode::All;
        q.select(3);
        assert_eq!(q.peek_next(), Some(1));

        // With repeat one
        q.repeat = RepeatMode::One;
        assert_eq!(q.peek_next(), Some(3));

        // With explicit queue
        q.repeat = RepeatMode::Off;
        q.add_explicit(&[42, 43]);
        assert_eq!(q.peek_next(), Some(42));
    }

    #[test]
    fn test_stop_after_current_stops_auto_advance_once() {
        let mut q = seq(3);
        assert_eq!(q.current(), Some(1));
        q.stop_after_current = true;
        // peek_next should report None because playback will stop after this track
        assert_eq!(q.peek_next(), None);
        // next() returns None and clears the one-shot flag
        assert_eq!(q.next(), None);
        assert_eq!(q.stop_after_current, false);
        // next manual skip_next continues normally
        assert_eq!(q.skip_next(), Some(2));
    }

    #[test]
    fn test_auto_advance_disabled_stops_all_automatic_progression() {
        let mut q = seq(3);
        q.auto_advance = false;
        assert_eq!(q.peek_next(), None);
        assert_eq!(q.next(), None);
        // manual skip_next still works
        assert_eq!(q.skip_next(), Some(2));
        assert_eq!(q.next(), None);
    }

    #[test]
    fn test_peek_prev() {
        let mut q = seq(3);
        q.select(2);
        assert_eq!(q.peek_prev(), Some(1));
        q.select(1);
        assert_eq!(q.peek_prev(), None);
        q.repeat = RepeatMode::All;
        assert_eq!(q.peek_prev(), Some(3));
    }

    #[test]
    fn test_peek_upcoming() {
        let mut q = seq(5); // items: [1, 2, 3, 4, 5], current = 1 (pos = 0)
        assert_eq!(q.peek_upcoming(3), vec![2, 3, 4]);
        assert_eq!(q.peek_upcoming(10), vec![2, 3, 4, 5]);

        // Explicit queue takes precedence
        q.add_explicit(&[99]);
        assert_eq!(q.peek_upcoming(3), vec![99, 2, 3]);

        // RepeatMode::All wraps
        q.repeat = RepeatMode::All;
        assert_eq!(q.peek_upcoming(5), vec![99, 2, 3, 4, 5]);
    }
}
