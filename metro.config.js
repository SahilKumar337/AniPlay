const { getDefaultConfig } = require('expo/metro-config');
const fs = require('fs');
const path = require('path');

const config = getDefaultConfig(__dirname);
const upstreamResolve = config.resolver.resolveRequest;

config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (
    platform === 'web' &&
    (moduleName.startsWith('./') || moduleName.startsWith('../')) &&
    (moduleName.endsWith('.js') || moduleName.endsWith('.jsx'))
  ) {
    const ext = moduleName.endsWith('.jsx') ? '.jsx' : '.js';
    const candidate = path.resolve(
      path.dirname(context.originModulePath),
      `${moduleName.slice(0, -ext.length)}.web${ext}`
    );
    if (fs.existsSync(candidate)) {
      return { type: 'sourceFile', filePath: candidate };
    }
  }
  if (upstreamResolve) {
    return upstreamResolve(context, moduleName, platform);
  }
  return context.resolveRequest(context, moduleName, platform);
};

module.exports = config;
