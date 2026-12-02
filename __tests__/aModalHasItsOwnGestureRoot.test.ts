import { PROJECT_ROOT, codeOnly, fs, path, sourceFiles } from "./support/node";

/**
 * A MODAL IS ITS OWN WINDOW — so a gesture inside one needs its own root.
 *
 * On Android a React Native `<Modal>` is drawn in a separate native root that
 * the app's `GestureHandlerRootView` never reaches. Every `GestureDetector`
 * inside it was therefore silently dead: the bottom sheets and the sidebar
 * could not be swiped shut ("swipe sae work ni kr aha models ka … jaise insta
 * ya indrive"). Nothing failed — a gesture that never fires looks exactly like
 * a person who did not swipe.
 *
 * The rule: a file that opens a `<Modal>` and uses `GestureDetector` also
 * puts a `GestureHandlerRootView` inside it. Found by scanning, not by a list,
 * so the next modal is held to it too. The shared sheet lives in ../core.
 */
const CORE = path.join(PROJECT_ROOT, "..", "core", "src");
const files = [...sourceFiles(path.join(PROJECT_ROOT, "src")), ...(fs.existsSync(CORE) ? sourceFiles(CORE) : [])];

test("every modal with a gesture in it carries its own gesture root", () => {
  const offenders = files
    .map((f) => ({ f, code: codeOnly(fs.readFileSync(f, "utf8")) }))
    .filter(({ code }) => /<Modal\b/.test(code) && /<GestureDetector\b/.test(code))
    .filter(({ code }) => {
      const modal = code.slice(code.indexOf("<Modal"));
      return !/<GestureHandlerRootView\b/.test(modal.slice(0, modal.indexOf("</Modal>")));
    })
    .map(({ f }) => path.relative(PROJECT_ROOT, f));

  expect(offenders).toEqual([]);
});

test("and it found the sheet it is about", () => {
  // A guard that reads nothing passes for ever.
  const sheet = files.find((f) => f.endsWith(path.join("ui", "BottomSheet.tsx")));
  expect(sheet).toBeDefined();
});
