const { withPodfile, withXcodeProject } = require('@expo/config-plugins');

const xcodeBuildSettings = {
  CLANG_ENABLE_EXPLICIT_MODULES: 'NO',
  SWIFT_ENABLE_EXPLICIT_MODULES: 'NO',
  ENABLE_USER_SCRIPT_SANDBOXING: 'NO',
};

module.exports = function withStableXcodeModules(config) {
  config = withXcodeProject(config, (modConfig) => {
    const configurations = modConfig.modResults.pbxXCBuildConfigurationSection();

    for (const buildConfiguration of Object.values(configurations)) {
      if (!buildConfiguration || typeof buildConfiguration !== 'object' || !buildConfiguration.buildSettings) {
        continue;
      }

      Object.assign(buildConfiguration.buildSettings, xcodeBuildSettings);
    }

    return modConfig;
  });

  return withPodfile(config, (modConfig) => {
    const contents = modConfig.modResults.contents;
    const moduleSettingsMarker = "build_settings['CLANG_ENABLE_EXPLICIT_MODULES']";
    const constantsScriptFixMarker = 'PROJECT_ROOT="${PODS_ROOT}/../.."';
    if (contents.includes(moduleSettingsMarker) && contents.includes(constantsScriptFixMarker)) {
      return modConfig;
    }

    const postInstallMarker = `    :ccache_enabled => ccache_enabled?(podfile_properties),\n    )\n`;
    if (!contents.includes(postInstallMarker)) {
      throw new Error('Could not find the React Native post-install hook in the iOS Podfile.');
    }

    let postInstallAdditions = '';
    if (!contents.includes(moduleSettingsMarker)) {
      postInstallAdditions += `    # Avoid missing SDK module files in shared Xcode build caches.
    installer.pods_project.targets.each do |target|
      target.build_configurations.each do |build_configuration|
        build_configuration.build_settings['CLANG_ENABLE_EXPLICIT_MODULES'] = 'NO'
        build_configuration.build_settings['SWIFT_ENABLE_EXPLICIT_MODULES'] = 'NO'
      end
    end
`;
    }
    if (!contents.includes(constantsScriptFixMarker)) {
      postInstallAdditions += `    installer.pods_project.targets.each do |target|
      next unless target.name == 'EXConstants'

      target.shell_script_build_phases.each do |build_phase|
        next unless build_phase.name == '[CP-User] Generate app.config for prebuilt Constants.manifest'

        build_phase.shell_script = 'mkdir -p "\${CONFIGURATION_BUILD_DIR}/EXConstants.bundle" && PROJECT_DIR=Pods PROJECT_ROOT="\${PODS_ROOT}/../.." "$PODS_TARGET_SRCROOT/../scripts/get-app-config-ios.sh"'
      end
    end
`;
    }

    modConfig.modResults.contents = contents.replace(postInstallMarker, `${postInstallMarker}${postInstallAdditions}`);

    return modConfig;
  });
};
