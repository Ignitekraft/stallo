const fs = require('node:fs');
const path = require('node:path');
const { withDangerousMod } = require('@expo/config-plugins');
const palettes = require('../theme-palette.json');

function renderColors(palette) {
  const resources = Object.entries(palette)
    .map(([token, value]) => {
      const androidValue = /^#[\da-f]{8}$/i.test(value)
        ? `#${value.slice(7, 9)}${value.slice(1, 7)}`
        : value;
      return `  <color name="stallo_${token}">${androidValue}</color>`;
    })
    .join('\n');

  return `<resources>\n${resources}\n</resources>\n`;
}

module.exports = function withStalloTheme(config) {
  return withDangerousMod(config, [
    'android',
    async (modConfig) => {
      const resourceRoot = path.join(modConfig.modRequest.platformProjectRoot, 'app/src/main/res');
      for (const [mode, palette] of Object.entries(palettes)) {
        const directory = mode === 'dark' ? 'values-night' : 'values';
        const target = path.join(resourceRoot, directory, 'stallo_theme.xml');
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, renderColors(palette));
      }
      return modConfig;
    },
  ]);
};
