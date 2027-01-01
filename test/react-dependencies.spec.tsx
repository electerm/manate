// @vitest-environment jsdom
import { act, render } from "@testing-library/react";
import React from "react";
import { expect, test, vi } from "vitest";

import { manage } from "../src/index.js";
import { Component } from "../src/react/class-components.js";
import { auto } from "../src/react/index.js";

test.each(["auto", "Component"])("%s tracks row changes", (kind) => {
  const first = manage(new Map([["title", "A"]]));
  const raw = new Map([["title", "B"]]);
  const second = manage(raw);
  const readSecond = vi.spyOn(raw, "get");
  const history: string[] = [];

  type Props = { showFirst: boolean };
  const title = ({ showFirst }: Props) => {
    const value = (showFirst ? first : second).get("title")!;
    history.push(value);
    return <span>{value}</span>;
  };
  class Row extends Component<Props> {
    render() {
      return title(this.props);
    }
  }
  const View = kind === "auto" ? auto(title) : Row;

  const view = render(<View showFirst />);
  view.rerender(<View showFirst={false} />);
  act(() => {
    first.set("title", "unused");
  });
  act(() => {
    second.set("title", "C");
  });
  expect(history).toEqual(["A", "B", "C"]);
  view.unmount();

  // React ignores updates after unmount, so check for stale reads too.
  readSecond.mockClear();
  act(() => {
    second.set("title", "D");
  });
  expect(readSecond).not.toHaveBeenCalled();
  readSecond.mockRestore();

  const next = render(<View showFirst={false} />);
  act(() => {
    second.set("title", "E");
  });
  expect(history).toEqual(["A", "B", "C", "D", "E"]);
  next.unmount();
});
