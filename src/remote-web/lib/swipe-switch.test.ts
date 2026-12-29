import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  NO_SWIPE_FEEDBACK,
  SWIPE_RESIST_MAX_PX,
  decideSwipe,
  headerSwipe,
  swipeFeedback,
  swipeThresholdPx,
  type SwipeRelease,
} from "./swipe-switch.js";

/** A 360px-wide terminal that fits the screen, in the middle of a list. */
function release(over: Partial<SwipeRelease> = {}): SwipeRelease {
  return {
    axis: "x",
    dx: 0,
    velocity: 0,
    width: 360,
    overflow: false,
    atLeftEdge: true,
    atRightEdge: true,
    hasPrev: true,
    hasNext: true,
    cancelled: false,
    ...over,
  };
}

describe("decideSwipe", () => {
  it("asks for a quarter of the width, and at least 72px", () => {
    assert.equal(swipeThresholdPx(360), 90);
    assert.equal(swipeThresholdPx(412), 103);
    assert.equal(swipeThresholdPx(200), 72);
  });

  it("switches to the next terminal when the finger moved left far enough, slowly", () => {
    assert.equal(decideSwipe(release({ dx: -90 })), "next");
    assert.equal(decideSwipe(release({ dx: -89 })), "none");
  });

  it("switches to the previous terminal when the finger moved right far enough", () => {
    assert.equal(decideSwipe(release({ dx: 120 })), "prev");
    assert.equal(decideSwipe(release({ dx: 60 })), "none");
  });

  it("takes a clear flick from a shorter drag, in the flick's direction only", () => {
    assert.equal(decideSwipe(release({ dx: -50, velocity: -0.9 })), "next");
    assert.equal(decideSwipe(release({ dx: 50, velocity: 0.9 })), "prev");
    assert.equal(decideSwipe(release({ dx: -50, velocity: -0.3 })), "none", "too slow");
    assert.equal(decideSwipe(release({ dx: -20, velocity: -2 })), "none", "too short");
    assert.equal(decideSwipe(release({ dx: -50, velocity: 0.9 })), "none", "came back");
  });

  it("never switches on a drag that locked vertical, however far it drifted", () => {
    assert.equal(decideSwipe(release({ axis: "y", dx: -300, velocity: -3 })), "none");
  });

  it("does nothing when the touch was cancelled or the finger did not move", () => {
    assert.equal(decideSwipe(release({ dx: -300, cancelled: true })), "none");
    assert.equal(decideSwipe(release({ dx: 0, velocity: -3 })), "none");
  });

  it("does not wrap: no previous before the first, no next after the last", () => {
    assert.equal(decideSwipe(release({ dx: 300, hasPrev: false })), "none");
    assert.equal(decideSwipe(release({ dx: -300, hasNext: false })), "none");
    assert.equal(decideSwipe(release({ dx: -300, hasPrev: false })), "next");
  });

  describe("when the grid is wider than the screen", () => {
    const wide = (over: Partial<SwipeRelease>) =>
      release({ overflow: true, atLeftEdge: false, atRightEdge: false, ...over });

    it("leaves a drag in the middle of the pan alone", () => {
      assert.equal(decideSwipe(wide({ dx: -300 })), "none");
      assert.equal(decideSwipe(wide({ dx: 300 })), "none");
    });

    it("switches only from the edge the finger pulls away from", () => {
      assert.equal(decideSwipe(wide({ dx: -120, atRightEdge: true })), "next");
      assert.equal(decideSwipe(wide({ dx: 120, atRightEdge: true })), "none");
      assert.equal(decideSwipe(wide({ dx: 120, atLeftEdge: true })), "prev");
      assert.equal(decideSwipe(wide({ dx: -120, atLeftEdge: true })), "none");
    });

    it("asks for the full distance there: a flick is how one pans", () => {
      assert.equal(decideSwipe(wide({ dx: -60, velocity: -2, atRightEdge: true })), "none");
    });
  });
});

describe("swipeFeedback", () => {
  it("lets the picture follow the finger and names the neighbour", () => {
    assert.deepEqual(swipeFeedback(release({ dx: -40 })), {
      offset: -40,
      target: "next",
      armed: false,
    });
    assert.deepEqual(swipeFeedback(release({ dx: 95 })), {
      offset: 95,
      target: "prev",
      armed: true,
    });
  });

  it("is armed exactly when letting go would switch by distance", () => {
    for (const dx of [-60, -89, -90, -200, 89, 90]) {
      const drag = release({ dx });
      assert.equal(swipeFeedback(drag).armed, decideSwipe(drag) !== "none", `dx ${String(dx)}`);
    }
  });

  it("gives a little and stops at the first and last terminal", () => {
    const first = swipeFeedback(release({ dx: 50, hasPrev: false }));
    assert.deepEqual(first, { offset: 10, target: null, armed: false });
    const far = swipeFeedback(release({ dx: -900, hasNext: false }));
    assert.equal(far.offset, -SWIPE_RESIST_MAX_PX);
    assert.equal(far.target, null);
  });

  it("moves nothing for a vertical drag or a pan", () => {
    assert.deepEqual(swipeFeedback(release({ axis: "y", dx: -200 })), NO_SWIPE_FEEDBACK);
    assert.deepEqual(
      swipeFeedback(release({ overflow: true, atLeftEdge: false, atRightEdge: false, dx: -200 })),
      NO_SWIPE_FEEDBACK,
    );
    assert.deepEqual(swipeFeedback(release({ dx: 0 })), NO_SWIPE_FEEDBACK);
  });
});

describe("headerSwipe", () => {
  it("reads a long, flat drag on the header", () => {
    assert.equal(headerSwipe(-80, 10), "next");
    assert.equal(headerSwipe(80, -10), "prev");
  });

  it("ignores a short or slanted one", () => {
    assert.equal(headerSwipe(-40, 0), null);
    assert.equal(headerSwipe(-80, 50), null);
  });
});
