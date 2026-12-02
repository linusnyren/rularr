# Rularr – Apple TV, iPhone and iPad

Generate the Xcode project with XcodeGen (`brew install xcodegen && xcodegen` in this folder). Scheme `RularrTV` is the
Apple TV app, scheme `Rularr` the iPhone/iPad app. See docs/apple-tv.md for the Apple TV app.

## iPhone and iPad

The same project builds **Rularr** for iPhone and iPad (scheme `Rularr`) from the same code: `Platform.swift` scales the
TV measurements per device (iPad ≈ 60 %, iPhone ≈ 42 %) and turns the TV-only parts (focus sections, Menu button,
card buttons, the player's transport-bar menus) into their touch equivalents. Sign-in is with a password by default;
the player has a close button and an audio/subtitle menu over the picture, and supports Picture in Picture.
