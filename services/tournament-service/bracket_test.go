package main

import (
	"fmt"
	"reflect"
	"strings"
	"testing"
)

func names(n int) []string {
	out := make([]string, n)
	for i := range out {
		out[i] = fmt.Sprintf("p%d", i+1) // p1 is seed 1
	}
	return out
}

func TestSeedOrder(t *testing.T) {
	cases := map[int][]int{
		2: {1, 2},
		4: {1, 4, 2, 3},
		8: {1, 8, 4, 5, 2, 7, 3, 6},
	}
	for size, want := range cases {
		if got := SeedOrder(size); !reflect.DeepEqual(got, want) {
			t.Errorf("SeedOrder(%d) = %v, want %v", size, got, want)
		}
	}
	// every seed appears exactly once, pairs add up to size+1
	for _, size := range []int{16, 32, 64} {
		o := SeedOrder(size)
		seen := map[int]bool{}
		for i := 0; i < size; i += 2 {
			if o[i]+o[i+1] != size+1 {
				t.Fatalf("size %d: pair %d,%d does not sum to %d", size, o[i], o[i+1], size+1)
			}
			seen[o[i]], seen[o[i+1]] = true, true
		}
		if len(seen) != size {
			t.Fatalf("size %d: seeds not unique", size)
		}
	}
}

func countMatches(b *Bracket) (real, byes int) {
	for _, m := range b.Matches {
		if m.Bye {
			byes++
		} else {
			real++
		}
	}
	return
}

func TestSingleEliminationFivePlayers(t *testing.T) {
	b := SingleElimination(names(5))
	if b.Size != 8 {
		t.Fatalf("size = %d, want 8", b.Size)
	}
	real, byes := countMatches(b)
	if byes != 3 || real != 4 {
		t.Fatalf("byes=%d real=%d, want 3 and 4", byes, real)
	}
	// the 3 best seeds got a bye and were placed in round 2 already
	r2 := b.Matches[4] // R2-0
	if r2.ID != "R2-0" || r2.A.Player == nil || *r2.A.Player != "p1" {
		t.Fatalf("p1 should be waiting in R2-0 slot a, got %+v", r2)
	}
}

func TestSingleEliminationSizes(t *testing.T) {
	for _, n := range []int{2, 3, 4, 8, 13, 16, 100} {
		b := SingleElimination(names(n))
		real, byes := countMatches(b)
		// a knockout with n players always needs exactly n-1 real matches
		if real != n-1 {
			t.Errorf("n=%d: real matches = %d, want %d", n, real, n-1)
		}
		if byes != b.Size-n {
			t.Errorf("n=%d: byes = %d, want %d", n, byes, b.Size-n)
		}
	}
	b := SingleElimination(names(2))
	if len(b.Matches) != 1 || b.Matches[0].Next != nil {
		t.Fatalf("n=2 should be a single final, got %+v", b.Matches)
	}
}

// play simulates the bracket: the better (lower) seed always wins. Returns for each match the two players.
func play(b *Bracket) map[string][2]string {
	seed := func(p string) int { var s int; fmt.Sscanf(p, "p%d", &s); return s }
	slots := map[string]*[2]string{}
	for _, m := range b.Matches {
		s := [2]string{}
		if m.A.Player != nil {
			s[0] = *m.A.Player
		}
		if m.B.Player != nil {
			s[1] = *m.B.Player
		}
		slots[m.ID] = &s
	}
	put := func(l *Link, p string) {
		if l == nil {
			return
		}
		i := 0
		if l.Slot == "b" {
			i = 1
		}
		slots[l.MatchID][i] = p
	}
	// matches are listed round by round, so one pass is enough for single elimination
	played := map[string][2]string{}
	for _, m := range b.Matches {
		s := slots[m.ID]
		if m.Bye || s[0] == "" || s[1] == "" {
			continue
		}
		played[m.ID] = *s
		w := s[0]
		if seed(s[1]) < seed(s[0]) {
			w = s[1]
		}
		put(m.Next, w)
	}
	return played
}

func TestSingleEliminationTopSeedsMeetInFinalOnly(t *testing.T) {
	for _, n := range []int{5, 8, 16, 21} {
		b := SingleElimination(names(n))
		final := b.Matches[len(b.Matches)-1]
		for id, pair := range play(b) {
			if pair[0] == pair[1] {
				t.Fatalf("n=%d: %s: a player meets itself", n, id)
			}
			if (pair[0] == "p1" && pair[1] == "p2") || (pair[0] == "p2" && pair[1] == "p1") {
				if id != final.ID {
					t.Errorf("n=%d: p1 and p2 meet in %s, only the final %s is allowed", n, id, final.ID)
				}
			}
		}
		if p, ok := play(b)[final.ID]; !ok || !(p[0] == "p1" || p[1] == "p1") {
			t.Errorf("n=%d: final should contain p1 when the best seed always wins: %v", n, p)
		}
	}
}

func TestRoundRobin(t *testing.T) {
	for _, n := range []int{2, 3, 4, 5, 8, 9} {
		b := RoundRobin(names(n))
		wantRounds := n - 1
		if n%2 == 1 {
			wantRounds = n
		}
		pairs := map[string]int{}
		rounds := map[int]bool{}
		perRound := map[int]map[string]bool{}
		for _, m := range b.Matches {
			rounds[m.Round] = true
			if perRound[m.Round] == nil {
				perRound[m.Round] = map[string]bool{}
			}
			if m.Bye {
				if m.A.Bye && m.B.Bye {
					t.Fatalf("n=%d: bye vs bye", n)
				}
				continue
			}
			a, c := *m.A.Player, *m.B.Player
			if a == c {
				t.Fatalf("n=%d: %s plays itself", n, a)
			}
			for _, p := range []string{a, c} {
				if perRound[m.Round][p] {
					t.Fatalf("n=%d round %d: %s plays twice", n, m.Round, p)
				}
				perRound[m.Round][p] = true
			}
			if a > c {
				a, c = c, a
			}
			pairs[a+"|"+c]++
		}
		if len(rounds) != wantRounds {
			t.Errorf("n=%d: rounds = %d, want %d", n, len(rounds), wantRounds)
		}
		if len(pairs) != n*(n-1)/2 {
			t.Errorf("n=%d: distinct pairs = %d, want %d", n, len(pairs), n*(n-1)/2)
		}
		for p, c := range pairs {
			if c != 1 {
				t.Errorf("n=%d: pair %s met %d times", n, p, c)
			}
		}
	}
}

func TestDoubleEliminationMatchCounts(t *testing.T) {
	for _, size := range []int{4, 8, 16} {
		b := DoubleElimination(names(size))
		if b.Size != size || len(b.Matches) != 2*size-2 {
			t.Errorf("N=%d: matches = %d, want %d", size, len(b.Matches), 2*size-2)
		}
		count := map[string]int{}
		for _, m := range b.Matches {
			count[m.Bracket]++
		}
		if count["winners"] != size-1 || count["losers"] != size-2 || count["final"] != 1 {
			t.Errorf("N=%d: split %v", size, count)
		}
	}
}

func TestDoubleEliminationGraphIsConsistent(t *testing.T) {
	for _, n := range []int{4, 5, 8, 11, 16} {
		b := DoubleElimination(names(n))
		ids := map[string]*Match{}
		for i := range b.Matches {
			ids[b.Matches[i].ID] = &b.Matches[i]
		}
		fed := map[string]int{} // "matchID/slot" -> times fed
		edges := map[string][]string{}
		for _, m := range b.Matches {
			for _, l := range []*Link{m.Next, m.LoserNext} {
				if l == nil {
					continue
				}
				if ids[l.MatchID] == nil {
					t.Fatalf("n=%d: %s points to missing match %s (dangling)", n, m.ID, l.MatchID)
				}
				if l.Slot != "a" && l.Slot != "b" {
					t.Fatalf("n=%d: bad slot %q", n, l.Slot)
				}
				fed[l.MatchID+"/"+l.Slot]++
				edges[m.ID] = append(edges[m.ID], l.MatchID)
			}
		}
		for _, m := range b.Matches {
			for _, s := range []string{"a", "b"} {
				want := 1
				if m.Bracket == "winners" && m.Round == 1 {
					want = 0 // seeded directly
				}
				if got := fed[m.ID+"/"+s]; got != want {
					t.Errorf("n=%d: slot %s/%s fed %d times, want %d", n, m.ID, s, got, want)
				}
			}
		}
		// acyclic: depth-first search with colors
		color := map[string]int{}
		var visit func(string) bool
		visit = func(id string) bool {
			color[id] = 1
			for _, nx := range edges[id] {
				if color[nx] == 1 || (color[nx] == 0 && !visit(nx)) {
					return false
				}
			}
			color[id] = 2
			return true
		}
		for id := range ids {
			if color[id] == 0 && !visit(id) {
				t.Fatalf("n=%d: cycle in bracket graph", n)
			}
		}
	}
}

func TestDoubleEliminationRoutingExamples(t *testing.T) {
	b := DoubleElimination(names(8)) // k=3: LB rounds 1..4
	find := func(id string) Match {
		for _, m := range b.Matches {
			if m.ID == id {
				return m
			}
		}
		t.Fatalf("no match %s", id)
		return Match{}
	}
	check := func(l *Link, id, slot string) {
		t.Helper()
		if l == nil || l.MatchID != id || l.Slot != slot {
			t.Errorf("got %+v, want %s/%s", l, id, slot)
		}
	}
	check(find("WB1-3").LoserNext, "LB1-1", "b")
	check(find("WB2-1").LoserNext, "LB2-1", "b")
	check(find("WB3-0").LoserNext, "LB4-0", "b")
	check(find("WB3-0").Next, "GF", "a")
	check(find("LB1-0").Next, "LB2-0", "a")
	check(find("LB2-1").Next, "LB3-0", "b")
	check(find("LB3-0").Next, "LB4-0", "a")
	check(find("LB4-0").Next, "GF", "b")
}

func TestDoubleEliminationByes(t *testing.T) {
	// 5 players -> N=8, seeds 6,7,8 are byes
	b := DoubleElimination(names(5))
	byID := map[string]Match{}
	for _, m := range b.Matches {
		byID[m.ID] = m
	}
	// seed 1 skips round 1 and waits in WB2-0
	if p := byID["WB2-0"].A.Player; p == nil || *p != "p1" {
		t.Errorf("p1 should already be in WB2-0, got %+v", byID["WB2-0"].A)
	}
	// LB1-1 gets the losers of two bye matches: both sides BYE -> it is a bye and feeds a BYE onward
	if m := byID["LB1-1"]; !m.A.Bye || !m.B.Bye || !m.Bye {
		t.Errorf("LB1-1 should be bye vs bye: %+v", m)
	}
	if !byID["LB2-1"].A.Bye {
		t.Errorf("LB2-1 slot a should receive a BYE: %+v", byID["LB2-1"])
	}
	// real matches before any result: only WB1-1 (p4 v p5), WB2-1 (p2 v p3) are playable
	var playable []string
	for _, m := range b.Matches {
		if !m.Bye && m.A.Player != nil && m.B.Player != nil {
			playable = append(playable, m.ID)
		}
	}
	if !reflect.DeepEqual(playable, []string{"WB1-1", "WB2-1"}) {
		t.Errorf("playable = %v", playable)
	}
}

func TestBuildValidation(t *testing.T) {
	cases := []struct {
		name    string
		format  string
		players []string
		wantErr string
	}{
		{"too few", FormatSingle, []string{"a"}, "between"},
		{"too many", FormatSingle, names(257), "between"},
		{"duplicate", FormatSingle, []string{"a", "b", "a"}, "duplicate"},
		{"empty id", FormatSingle, []string{"a", ""}, "empty"},
		{"bad format", "swiss", []string{"a", "b"}, "unknown format"},
	}
	for _, c := range cases {
		_, err := Build(c.format, c.players)
		if err == nil || !strings.Contains(err.Error(), c.wantErr) {
			t.Errorf("%s: err = %v, want containing %q", c.name, err, c.wantErr)
		}
	}
	if _, err := Build(FormatDouble, names(256)); err != nil {
		t.Errorf("256 players should be accepted: %v", err)
	}
}
