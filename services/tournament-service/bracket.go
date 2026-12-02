// Package main - tournament bracket generation.
//
// Everything in this file is a PURE function: players in, bracket out. No I/O, no clock, no randomness,
// so every property ("each pair meets once", "top seeds meet late") can be unit tested.
// Walk-through for learners: docs/learning (Go primer) and the tests in bracket_test.go.
package main

import (
	"errors"
	"fmt"
	"math/bits"
)

// Slot is one side of a match: a player id, a BYE ("nobody here, the opponent advances"), or still empty
// (waiting for the winner/loser of an earlier match).
type Slot struct {
	Player *string `json:"player"` // null until known
	Bye    bool    `json:"bye"`
}

// Link says where a winner (or loser) goes next: a match id and which slot ("a" or "b").
type Link struct {
	MatchID string `json:"matchId"`
	Slot    string `json:"slot"`
}

// Match is one node of the bracket graph.
type Match struct {
	ID        string `json:"id"`
	Bracket   string `json:"bracket"` // main | winners | losers | final | round_robin
	Round     int    `json:"round"`   // 1-based
	Index     int    `json:"index"`   // 0-based inside the round
	A         Slot   `json:"a"`
	B         Slot   `json:"b"`
	Bye       bool   `json:"bye"`                 // true when one side is a BYE: the other player advances automatically
	Next      *Link  `json:"next,omitempty"`      // where the winner goes
	LoserNext *Link  `json:"loserNext,omitempty"` // double elimination: where the loser goes
}

// Bracket is the full tournament structure.
type Bracket struct {
	Format  string  `json:"format"`
	Size    int     `json:"size"` // bracket size (power of two) or number of players (round robin)
	Matches []Match `json:"matches"`
}

const (
	FormatSingle     = "single"
	FormatDouble     = "double"
	FormatRoundRobin = "round_robin"

	MinPlayers = 2
	MaxPlayers = 256
)

// Build validates the input and generates the bracket. `players` must be ordered by seed (best first).
func Build(format string, players []string) (*Bracket, error) {
	if len(players) < MinPlayers || len(players) > MaxPlayers {
		return nil, fmt.Errorf("players must be between %d and %d", MinPlayers, MaxPlayers)
	}
	seen := make(map[string]struct{}, len(players))
	for _, p := range players {
		if p == "" {
			return nil, errors.New("player ids must not be empty")
		}
		if _, dup := seen[p]; dup {
			return nil, fmt.Errorf("duplicate player id %q", p)
		}
		seen[p] = struct{}{}
	}
	switch format {
	case FormatSingle:
		return SingleElimination(players), nil
	case FormatDouble:
		return DoubleElimination(players), nil
	case FormatRoundRobin:
		return RoundRobin(players), nil
	default:
		return nil, fmt.Errorf("unknown format %q (use single, double or round_robin)", format)
	}
}

// nextPow2 returns the smallest power of two >= n (n >= 1).
func nextPow2(n int) int {
	if n <= 1 {
		return 1
	}
	return 1 << bits.Len(uint(n-1))
}

// SeedOrder returns, for a bracket of `size` (a power of two), the seed that sits at each position of
// round 1, top to bottom. Adjacent pairs are the round-1 matches.
//
//	size 2: [1 2]            size 4: [1 4 2 3]            size 8: [1 8 4 5 2 7 3 6]
//
// Rule: take the order for size/2 and put, next to each seed s, its opponent size+1-s. Because of this
// recursion, seeds 1 and 2 are in opposite halves and can only meet in the final, seeds 1-4 can only
// meet from the semi-finals on, and so on.
func SeedOrder(size int) []int {
	order := []int{1, 2}
	for len(order) < size {
		next := make([]int, 0, len(order)*2)
		sum := len(order)*2 + 1
		for _, s := range order {
			next = append(next, s, sum-s)
		}
		order = next
	}
	return order[:size]
}

func playerSlot(players []string, seed int) Slot {
	if seed > len(players) {
		return Slot{Bye: true}
	}
	p := players[seed-1]
	return Slot{Player: &p}
}

func slotName(index int) string {
	if index%2 == 0 {
		return "a"
	}
	return "b"
}

// ---------------------------------------------------------------------------------------------------
// bye resolution (shared by single and double elimination)
// ---------------------------------------------------------------------------------------------------

type graph struct {
	matches []Match
	byID    map[string]int
}

func newGraph() *graph { return &graph{byID: map[string]int{}} }

func (g *graph) add(m Match) {
	g.byID[m.ID] = len(g.matches)
	g.matches = append(g.matches, m)
}

func (g *graph) get(id string) *Match { return &g.matches[g.byID[id]] }

func isEmpty(s Slot) bool { return s.Player == nil && !s.Bye }

// feed puts `v` in the empty slot named by `l`. Returns true if something changed.
func (g *graph) feed(l *Link, v Slot) bool {
	if l == nil {
		return false
	}
	m := g.get(l.MatchID)
	target := &m.A
	if l.Slot == "b" {
		target = &m.B
	}
	if !isEmpty(*target) {
		return false
	}
	*target = v
	return true
}

// resolveByes propagates BYEs until nothing changes:
//   - a match with a BYE side is flagged Bye; it has no loser, so its loser slot (double elimination)
//     receives a BYE too;
//   - if the other side already holds a player, that player advances to the winner slot;
//   - a match with two BYEs sends a BYE onward as its "winner".
//
// In double elimination a match in the losers bracket can have a BYE side while the other side is still
// waiting for a real match to finish: it keeps Bye=true and whoever arrives advances automatically.
func (g *graph) resolveByes() {
	for changed := true; changed; {
		changed = false
		for i := range g.matches {
			m := &g.matches[i]
			if !m.A.Bye && !m.B.Bye {
				continue
			}
			m.Bye = true
			if g.feed(m.LoserNext, Slot{Bye: true}) {
				changed = true
			}
			switch {
			case m.A.Bye && m.B.Bye:
				changed = g.feed(m.Next, Slot{Bye: true}) || changed
			case m.A.Bye && m.B.Player != nil:
				changed = g.feed(m.Next, Slot{Player: m.B.Player}) || changed
			case m.B.Bye && m.A.Player != nil:
				changed = g.feed(m.Next, Slot{Player: m.A.Player}) || changed
			}
		}
	}
}

// ---------------------------------------------------------------------------------------------------
// single elimination
// ---------------------------------------------------------------------------------------------------

// SingleElimination builds a knockout bracket. Players are padded with BYEs up to a power of two; the
// best seeds receive the BYEs, which are resolved immediately (the player is placed in round 2).
func SingleElimination(players []string) *Bracket {
	size := nextPow2(len(players))
	rounds := bits.TrailingZeros(uint(size))
	order := SeedOrder(size)
	g := newGraph()

	for r := 1; r <= rounds; r++ {
		count := size >> r
		for i := 0; i < count; i++ {
			m := Match{ID: fmt.Sprintf("R%d-%d", r, i), Bracket: "main", Round: r, Index: i}
			if r == 1 {
				m.A = playerSlot(players, order[2*i])
				m.B = playerSlot(players, order[2*i+1])
			}
			if r < rounds {
				m.Next = &Link{MatchID: fmt.Sprintf("R%d-%d", r+1, i/2), Slot: slotName(i)}
			}
			g.add(m)
		}
	}
	g.resolveByes()
	return &Bracket{Format: FormatSingle, Size: size, Matches: g.matches}
}

// ---------------------------------------------------------------------------------------------------
// double elimination
// ---------------------------------------------------------------------------------------------------

// DoubleElimination builds winners bracket + losers bracket + grand final (no bracket reset), for a
// padded size N = 2^k, k >= 2. Total matches: 2N-2.
//
//	WB rounds: 1..k, round r has N/2^r matches.
//	LB rounds: 1..2(k-1); rounds 2j-1 and 2j both have N/2^(j+1) matches.
//	  odd LB rounds  : survivors of the previous LB round play each other (or losers of WB round 1)
//	  even LB rounds : LB survivors play the players who just dropped out of the winners bracket
//
// Routing (m = match index):
//
//	WB(r,m)   winner -> WB(r+1, m/2) slot m%2 ; WB final winner -> GF slot a
//	WB(1,m)   loser  -> LB(1, m/2)   slot m%2
//	WB(r>=2,m) loser -> LB(2(r-1), m) slot b
//	LB(2j-1,m) winner -> LB(2j, m) slot a
//	LB(2j,m)   winner -> LB(2j+1, m/2) slot m%2 ; last LB winner -> GF slot b
//
// BYEs (non power-of-two player counts) are resolved by advancing the opposing player; see resolveByes.
func DoubleElimination(players []string) *Bracket {
	size := nextPow2(len(players))
	if size < 4 {
		size = 4
	}
	k := bits.TrailingZeros(uint(size))
	order := SeedOrder(size)
	g := newGraph()

	// Winners bracket
	for r := 1; r <= k; r++ {
		for m := 0; m < size>>r; m++ {
			match := Match{ID: fmt.Sprintf("WB%d-%d", r, m), Bracket: "winners", Round: r, Index: m}
			if r == 1 {
				match.A = playerSlot(players, order[2*m])
				match.B = playerSlot(players, order[2*m+1])
			}
			if r < k {
				match.Next = &Link{MatchID: fmt.Sprintf("WB%d-%d", r+1, m/2), Slot: slotName(m)}
			} else {
				match.Next = &Link{MatchID: "GF", Slot: "a"}
			}
			if r == 1 {
				match.LoserNext = &Link{MatchID: fmt.Sprintf("LB1-%d", m/2), Slot: slotName(m)}
			} else {
				match.LoserNext = &Link{MatchID: fmt.Sprintf("LB%d-%d", 2*(r-1), m), Slot: "b"}
			}
			g.add(match)
		}
	}

	// Losers bracket
	lbRounds := 2 * (k - 1)
	for lr := 1; lr <= lbRounds; lr++ {
		j := (lr + 1) / 2 // lr = 2j-1 or 2j
		for m := 0; m < size>>(j+1); m++ {
			match := Match{ID: fmt.Sprintf("LB%d-%d", lr, m), Bracket: "losers", Round: lr, Index: m}
			switch {
			case lr%2 == 1: // odd round -> same index in the next (even) round, slot a
				match.Next = &Link{MatchID: fmt.Sprintf("LB%d-%d", lr+1, m), Slot: "a"}
			case lr < lbRounds: // even round -> halve the field
				match.Next = &Link{MatchID: fmt.Sprintf("LB%d-%d", lr+1, m/2), Slot: slotName(m)}
			default: // last losers round -> grand final
				match.Next = &Link{MatchID: "GF", Slot: "b"}
			}
			g.add(match)
		}
	}

	g.add(Match{ID: "GF", Bracket: "final", Round: 1, Index: 0})
	g.resolveByes()
	return &Bracket{Format: FormatDouble, Size: size, Matches: g.matches}
}

// ---------------------------------------------------------------------------------------------------
// round robin
// ---------------------------------------------------------------------------------------------------

// RoundRobin uses the circle method: fix the first player, rotate the others one step per round.
// With n players (n even) there are n-1 rounds; with n odd a BYE is added (n rounds, each player sits
// out once). Matches against the BYE are included with Bye=true so the UI can show who rests.
func RoundRobin(players []string) *Bracket {
	ring := make([]*string, 0, len(players)+1)
	for i := range players {
		ring = append(ring, &players[i])
	}
	if len(ring)%2 == 1 {
		ring = append(ring, nil) // nil = BYE
	}
	n := len(ring)
	var matches []Match

	for r := 1; r <= n-1; r++ {
		for i := 0; i < n/2; i++ {
			a, b := ring[i], ring[n-1-i]
			m := Match{ID: fmt.Sprintf("RR%d-%d", r, i), Bracket: "round_robin", Round: r, Index: i}
			m.A, m.B = rrSlot(a), rrSlot(b)
			m.Bye = a == nil || b == nil
			matches = append(matches, m)
		}
		// rotate everyone except ring[0] one position to the right
		last := ring[n-1]
		copy(ring[2:], ring[1:n-1])
		ring[1] = last
	}
	return &Bracket{Format: FormatRoundRobin, Size: len(players), Matches: matches}
}

func rrSlot(p *string) Slot {
	if p == nil {
		return Slot{Bye: true}
	}
	return Slot{Player: p}
}
