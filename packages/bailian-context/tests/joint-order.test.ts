import { expect, it } from "vitest";
import { jointOrder, type Item } from "../src/v3/recall.ts";

function passage(text: string, score: number, source = "local"): Item {
  return { text, score, ref: source + text, source };
}

it("compares query coverage across channels without comparing provider scores", () => {
  const local = ["north gate", "north pier", "north tower", "north station"].map((text, index) =>
    passage(text, 100 - index),
  );
  const extra = passage("north ferry", -1, "memory");
  const weak = passage("unrelated", 100000, "knowledge");
  const terms = ["north", "gate", "ferry"];
  const order = jointOrder(local, [weak, extra], terms, 4);
  expect(order.slice(0, 2)).toEqual([local[0], extra]);
  expect(order.slice(0, 4)).not.toContain(weak);
  expect(jointOrder(local, [], terms, 4)).toEqual(local);
});

it("keeps local qualifiers and ranks complementary passages before duplicate fallbacks", () => {
  const local = passage("north gate except weekends", 10);
  const copy = { ...passage("north gate", 2, "knowledge"), parentRef: local.ref };
  const same = passage(local.text, 2, "memory");
  const extra = passage("ferry", 2, "knowledge");
  const order = jointOrder([local], [copy, same, extra], ["north", "gate", "ferry"], 2);
  expect(order).toEqual([local, extra, copy, same]);
});
