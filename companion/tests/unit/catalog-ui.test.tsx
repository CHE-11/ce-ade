import { renderToStaticMarkup } from "react-dom/server";
import { it, expect } from "vitest";
import { CatalogList, DesktopField, useListing } from "../../src/components/CatalogList";
import { Timeline } from "../../src/components/ConversationView";
import { blank, projectList, type Desktop } from "../../src/lib/list-filters";
import { demo } from "../../src/lib/demo";
import { initialCatalog } from "../../src/app/demo/DemoShell";

const data = initialCatalog(demo());
const desktop = { device: "office", thread: "demo", data } as Desktop;
const items = [{ id: "office", name: "Studio", status: "Connected" }];
function Preview({ attention = false, query = "" }) {
  const listing = useListing("demo", attention);
  const now = data.chats[0].updated;
  const filters = { ...blank, query };
  return (
    <CatalogList
      listing={{ ...listing, filters }}
      now={now}
      model={projectList([desktop], "", filters, [], listing.view.sort, attention, now)}
      desktop={
        <DesktopField
          items={items}
          value="office"
          choose={() => {}}
          access={data.access}
          multiple={false}
        />
      }
      pins={[]}
      pin={() => {}}
      open={() => {}}
      archiveAction={() => () => {}}
      create={() => {}}
      empty=""
    />
  );
}
it("keeps queued messages out of the conversation timeline", () => {
  const chat = data.chats.find((item) => item.stopTurn)!;
  const html = renderToStaticMarkup(
    <Timeline chat={chat} decide={false} send={false} submit={() => {}} load={() => {}} />,
  );
  expect(html).toContain("Working…");
  expect(html).not.toContain("Queued messages");
  expect(html).not.toContain("Check the retry path after reconnect.");
  expect(html).not.toContain('id="queued-messages"');
});
it("renders collapsed projects with custom controls and reveals search matches", () => {
  const html = renderToStaticMarkup(<Preview />);
  expect(html).not.toContain("<select");
  expect(html.indexOf('aria-label="Desktop"')).toBeLessThan(
    html.indexOf('aria-label="Filter by project"'),
  );
  expect(html).toContain('class="disclose" aria-expanded="false"');
  expect(html).not.toContain("Sync session history");
  expect(renderToStaticMarkup(<Preview query="Sync session" />)).toContain("Sync session history");
});
it("renders requests above activity, with accessible status names", () => {
  const html = renderToStaticMarkup(<Preview attention />);
  expect(html).toContain("Waiting for you");
  expect(html.indexOf("Waiting for you")).toBeLessThan(html.indexOf("Sync session history"));
  for (const name of ["Approval required", "Question pending", "Running"])
    expect(html).toContain('aria-label="' + name + '"');
});
it("separates missing, mixed, read-only and optional desktop grants", () => {
  function permissions(access?: typeof data.access, multiple = false) {
    return renderToStaticMarkup(
      <DesktopField
        items={items}
        value="office"
        choose={() => {}}
        access={access}
        multiple={multiple}
      />,
    );
  }
  expect(permissions()).toContain("Permissions unavailable");
  expect(permissions(undefined, true)).toContain("Varies by desktop");
  expect(permissions({ create: false, send: false, decide: false })).toContain("Read only");
  expect(permissions({ ...data.access, stop: undefined })).not.toContain("Stop running agents");
  expect(permissions(data.access)).toContain("Stop running agents");
});
