// Package main implements the CueSync ranking service.
//
// Elo in one paragraph: every player has a rating. Before a match we compute the probability
// that A beats B from the rating gap. After the match, the winner takes points from the loser:
// a lot if the win was a surprise, few if it was expected. The exchange is zero-sum.
package main

import "math"

// Player is the input of a rating update.
type Player struct {
	Rating float64 `json:"rating"`
	Games  int     `json:"games"`
}

// Result is the output of a rating update.
type Result struct {
	A         float64 `json:"a"`
	B         float64 `json:"b"`
	ExpectedA float64 `json:"expectedA"`
}

// ExpectedScore returns the probability (0..1) that a player rated ra beats a player rated rb.
// A 400 point gap means roughly 10-to-1 odds - this is the standard Elo scale.
func ExpectedScore(ra, rb float64) float64 {
	return 1 / (1 + math.Pow(10, (rb-ra)/400))
}

// KFactor controls how fast a rating moves. New players move fast (their rating is uncertain),
// established players move slowly (their rating is trusted).
func KFactor(p Player) float64 {
	switch {
	case p.Games < 30:
		return 40
	case p.Rating >= 2400:
		return 10
	default:
		return 20
	}
}

// Update computes the new ratings after a match. winner must be "a" or "b".
func Update(a, b Player, winner string) Result {
	expA := ExpectedScore(a.Rating, b.Rating)
	scoreA := 0.0
	if winner == "a" {
		scoreA = 1.0
	}
	newA := a.Rating + KFactor(a)*(scoreA-expA)
	newB := b.Rating + KFactor(b)*((1-scoreA)-(1-expA))
	return Result{A: round2(newA), B: round2(newB), ExpectedA: math.Round(expA*10000) / 10000}
}

func round2(v float64) float64 { return math.Round(v*100) / 100 }
