require 'json'

package = JSON.parse(File.read(File.join(__dir__, 'package.json')))

Pod::Spec.new do |s|
  s.name = 'CapgoCapacitorNativeSurface'
  s.version = package['version']
  s.summary = package['description']
  s.license = package['license']
  s.homepage = package['repository']['url']
  s.author = package['author']
  s.source = { :git => package['repository']['url'], :tag => s.version.to_s }
  s.source_files = 'ios/Sources/**/*.{swift,h,m}'
  s.ios.deployment_target = '16.0'
  s.dependency 'Capacitor', '~> 9.0'
  s.frameworks = 'Metal', 'VideoToolbox', 'CoreMedia', 'CoreVideo', 'AVFoundation', 'Network', 'WebKit', 'UIKit'
  s.swift_version = '5.9'
end
