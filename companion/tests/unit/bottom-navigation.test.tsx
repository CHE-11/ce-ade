import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { BottomNavigation } from "../../src/components/BottomNavigation";

it("shows the Needs Attention count in place of the alert icon when the count is above zero", () => {
  const empty = renderToStaticMarkup(
    <BottomNavigation tab={0} onTab={() => {}} count={0} />,
  );
  const emptyTab = empty.slice(
    empty.indexOf('id="companion-tab-1"'),
    empty.indexOf('id="companion-tab-2"'),
  );
  expect(emptyTab).toContain("lucide-circle-alert");
  expect(emptyTab).not.toContain("companion-attention-count");

  const counted = renderToStaticMarkup(
    <BottomNavigation tab={0} onTab={() => {}} count={3} />,
  );
  const countedTab = counted.slice(
    counted.indexOf('id="companion-tab-1"'),
    counted.indexOf('id="companion-tab-2"'),
  );
  expect(countedTab).toContain('id="companion-attention-count"');
  expect(countedTab).toContain(">3</b>");
  expect(countedTab).not.toContain("lucide-circle-alert");
  expect(counted).toContain("lucide-monitor");
  expect(counted).toContain("lucide-folders");
  expect(counted).toContain("lucide-settings");
});
