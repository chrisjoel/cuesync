package main

import (
	"math"
	"testing"
)

func TestExpectedScore(t *testing.T) {
	if got := ExpectedScore(1500, 1500); math.Abs(got-0.5) > 1e-9 {
		t.Fatalf("equal ratings should be 50%%, got %v", got)
	}
	// 400 points above => ~10:1 favourite => ~0.909
	if got := ExpectedScore(1900, 1500); math.Abs(got-0.9091) > 0.001 {
		t.Fatalf("400 point gap should be ~0.909, got %v", got)
	}
}

func TestUpdateEqualPlayersWinnerTakesHalfK(t *testing.T) {
	a := Player{Rating: 1500, Games: 100}
	b := Player{Rating: 1500, Games: 100}
	r := Update(a, b, "a")
	if r.A != 1510 || r.B != 1490 { // K=20, expected 0.5 => +/-10
		t.Fatalf("want 1510/1490, got %v/%v", r.A, r.B)
	}
}

func TestUpdateIsZeroSumWhenKFactorsMatch(t *testing.T) {
	a := Player{Rating: 1620, Games: 80}
	b := Player{Rating: 1480, Games: 80}
	for _, w := range []string{"a", "b"} {
		r := Update(a, b, w)
		if math.Abs((r.A+r.B)-(a.Rating+b.Rating)) > 0.02 {
			t.Fatalf("not zero-sum for winner %s: %v", w, r)
		}
	}
}

func TestUpsetMovesMorePointsThanExpectedWin(t *testing.T) {
	strong := Player{Rating: 1800, Games: 100}
	weak := Player{Rating: 1400, Games: 100}
	upset := Update(strong, weak, "b")    // weak wins
	expected := Update(strong, weak, "a") // strong wins
	if (weak.Rating - upset.B) >= 0 {
		t.Fatal("upset winner should gain points")
	}
	gainUpset := upset.B - weak.Rating
	gainExpected := expected.A - strong.Rating
	if gainUpset <= gainExpected {
		t.Fatalf("an upset (%v) must move more points than an expected win (%v)", gainUpset, gainExpected)
	}
}

func TestNewPlayersMoveFaster(t *testing.T) {
	if KFactor(Player{Rating: 1500, Games: 5}) <= KFactor(Player{Rating: 1500, Games: 100}) {
		t.Fatal("new players must have a larger K")
	}
}
