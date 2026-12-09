# SparkleScript

SparkleScript is the mod format used by the Mod Manager. It was created by sparklecat for [plural-star-mods](https://github.com/sparklecatdev/plural-star-mods), and this page adapts [their guide](https://github.com/sparklecatdev/plural-star-mods/blob/main/SPARKLESCRIPT.md) for the official app.

A mod is a JavaScript file that runs inside Plural Star with the same access the app has. It can read, change or delete app data and files, use the network and native modules, change the interface, and crash the app. Only run mods you trust.

## Turning mods on

1. Open the Hub and tap **Mod Manager**.
2. Turn on **Enable SparkleScript** and confirm. It is off by default.
3. Tap **Import .sparkle** and pick a mod file. New mods start switched off.
4. Review the mod, then turn on its switch.

Each mod has its own switch, and the SparkleScript switch turns all of them off at once. You can keep up to 20 mods, each up to 1 MiB.

## Writing a mod

A mod is a UTF-8 text file with the `.sparkle` extension. The first line holds the mod's details as JSON, after `// sparkle `. Everything after the first line is JavaScript.

| Field | Required | Rules |
|---|---|---|
| `name` | Yes | Up to 80 characters |
| `version` | Yes | Three numbers, like `1.0.0` |
| `description` | No | Up to 500 characters |

```js
// sparkle {"name":"Hello banner","version":"1.0.0","description":"Adds a small banner under the app"}
const {React, ReactNative} = api;
const bar = api.css`padding: 8px; background-color: #302540;`;
const label = api.css`color: #E5B5FF; text-align: center; font-size: 13px;`;

function HelloBanner({children}) {
  return React.createElement(ReactNative.View, {style: {flex: 1}},
    children,
    React.createElement(ReactNative.View, {style: bar},
      React.createElement(ReactNative.Text, {style: label}, 'Hello from a mod!')));
}

api.wrapApp(HelloBanner);
```

Mods must be plain JavaScript that the app's Hermes engine can run. If you write in JSX or TypeScript, or use packages, compile everything into one file first.

## When mods run

- Mods start once the app has loaded and is unlocked, or right away when you turn one on.
- Each mod runs once per app start. Locking and unlocking the app does not restart it.
- Turning a mod off, removing it, or importing a new version runs its cleanup functions and removes its wrappers.
- Changes a mod made to storage, settings or anything else stay until the mod undoes them. Restart the app if something looks stuck.
- If a mod throws while starting, an alert shows the error and that mod stops. Errors in timers, promises and other later code are the mod's job to catch.

## Load order

Mods load from the top of the list down. The top mod starts first, and its wrapper sits outermost, around the wrappers of the mods below it. If one mod relies on another, put the one it relies on higher.

- Turn on 🤏 to drag a mod by its ⠿ handle, or use the ▲ and ▼ arrows. The order saves as you move mods.
- Tap **Save & Reload** to apply a new order right away. It runs every mod's cleanup and starts the mods again from the top. If a mod wraps the app, the screen rebuilds and you land back on the Hub.
- Without a reload, a new order applies the next time mods start: when the app starts, or when you turn SparkleScript off and back on.
- A mod you turn on later starts after the ones already running. When it adds a wrapper, every wrapper is stacked in the current list order.
- A mod that failed to start is tried again the next time you change anything in the Mod Manager. If it failed because it needs another mod, move that mod higher and it runs right away.

## Safety nets

- If the app closes while a mod is starting, that mod is turned off the next time the app opens.
- If the app hits an error while mods are running, SparkleScript is turned off so the app can recover. Turn it back on in the Mod Manager.
- Mods are stored only on the device you imported them on. They are not synced to your other devices or the cloud, and they are not part of backups. **Delete All Data** under Import / Export removes them.

## The `api` object

Every mod receives one object, `api`.

| Member | What it is |
|---|---|
| `api.React` | The app's React. Use `React.createElement` to build components. |
| `api.ReactNative` | React Native: its components, APIs and `NativeModules`. |
| `api.store` | The app's Zustand store hook, with `getState`, `setState` and `subscribe`. What it holds can change between app versions. |
| `api.storage` | AsyncStorage, for reading and writing app storage. |
| `api.files` | react-native-blob-util, for files and networking. |
| `api.fetch` | The app's `fetch`. |
| `api.css` | Turns CSS-style declarations into a React Native style object. See below. |
| `api.wrapApp(Component)` | Wraps the app in a component that receives `children`. It can add interface around the app or replace it. Several mods can wrap the app at once. |
| `api.onDispose(callback)` | Registers a cleanup function that runs when the mod stops. Use it for timers and subscriptions. |

Mods also get the global JavaScript features of the app's runtime. Which native modules exist depends on the app version.

```js
// sparkle {"name":"Front logger","version":"1.0.0"}
const stop = api.store.subscribe((state, previous) => {
  if (state.front !== previous.front) console.log('Front changed');
});
api.onDispose(stop);
```

## The `api.css` helper

`api.css` takes a string or a tagged template.

```js
const card = api.css`background-color: #302540; padding: 16px; border-radius: 12px;`;
const title = api.css('color: white; font-size: 18px; font-weight: 700;');
```

- Numbers and `px` values become plain numbers.
- Percentages work for widths, heights, positions, margins, paddings and `flex-basis`.
- `auto` works for `width`, `height`, positions, margins and `flex-basis`.
- Use one value per declaration, like `margin-top` and `margin-left` instead of `margin: 4px 8px`.
- An unsupported property or value throws an error.

Supported properties:

- Size and position: `width`, `height`, `min-width`, `min-height`, `max-width`, `max-height`, `top`, `right`, `bottom`, `left`, `z-index`, `position`, `display`, `overflow`
- Spacing: `margin` and `padding` with their `-top`, `-right`, `-bottom` and `-left` forms, `gap`, `row-gap`, `column-gap`
- Borders: `border-width`, `border-color` and their per-side forms, `border-radius` and its per-corner forms
- Flex: `flex`, `flex-grow`, `flex-shrink`, `flex-basis`, `flex-direction`, `flex-wrap`, `align-items`, `align-self`, `align-content`, `justify-content`
- Text: `color`, `font-size`, `font-family`, `font-style`, `font-weight`, `line-height`, `letter-spacing`, `text-align`, `text-transform`, `text-decoration-line`
- Other: `background-color`, `opacity`, `elevation`, `resize-mode`

This is a converter, not a stylesheet. Selectors, cascading, media queries and animations are not supported, and it does not restyle the app's own screens. Use the styles on components your mod creates, and use `api.wrapApp` to place them around the app.

## Editing and removing

- **Edit** lets you share the mod's code to a text editor. Save your changes as a `.sparkle` file, then choose **Import edited file**. The new version starts switched off.
- **Remove** deletes the mod from this device.
- **New mod** explains how to start one in a text editor.

## On Desktop

The Desktop app has the same Mod Manager as a tile on the dashboard. Mods, switches, load order and the safety nets work the same way. These parts differ:

- Mods run on Chromium's JavaScript engine, not Hermes, inside the app window. Build interface with HTML elements like `div` and `span` through `React.createElement`. `api.ReactNative` and `api.files` are not available.
- `api.storage` works on the Desktop app's storage with the same calls as AsyncStorage: `getItem`, `setItem`, `removeItem`, `getAllKeys`, `multiGet`, `multiSet` and `multiRemove`. Text that holds a JSON object, array, number, `true` or `false` is stored as that value, and `getItem` gives it back as JSON text. Other text is stored and given back as it is.
- `api.fetch` is the window's `fetch`. Other websites must allow requests from the app, the same as for any web page.
- `api.css` returns the same style object. React adds `px` to plain numbers on HTML elements. `line-height` keeps the `px` you write, and a plain number there is a multiple of the font size, as in CSS.
- A code error shows when the mod starts, not when you import it.
- **Edit** saves the mod's code to a `.sparkle` file instead of sharing it.
- Drag a mod's card or use the ▲ and ▼ arrows to change the load order. **Save & Reload** rebuilds the window's content and keeps you in the Mod Manager.
- The app fills the window, so give a wrapper's outer element the full height.

```js
// sparkle {"name":"Hello banner","version":"1.0.0","description":"Adds a small banner under the app"}
const {React} = api;
const banner = api.css`padding: 8px; background-color: #302540; color: #E5B5FF; text-align: center; font-size: 13px;`;

function HelloBanner({children}) {
  return React.createElement('div', {style: {display: 'flex', flexDirection: 'column', height: '100%'}},
    React.createElement('div', {style: {flex: 1, minHeight: 0}}, children),
    React.createElement('div', {style: banner}, 'Hello from a mod!'));
}

api.wrapApp(HelloBanner);
```

## Older scripts

The patched app also accepts an older format that starts with `mod "Name" version "1.0.0" {`. The Mod Manager does not. Rewrite those mods in JavaScript using the format above.
