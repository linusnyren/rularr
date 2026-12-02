import SwiftUI

// One code base for Apple TV, iPhone and iPad. The views were drawn for the TV (1920 points wide); on iPad and iPhone
// the same measurements are scaled down, and the few TV-only things (focus sections, the Menu button, the card button
// style, the player's own menus) become no-ops or their touch equivalent.

enum UI {
    #if os(tvOS)
    static let isTV = true
    static let scale: CGFloat = 1
    #else
    static let isTV = false
    /// From the window's short side, so every model gets the same look: iPhone SE/mini ≈ 0.40, iPhone ≈ 0.42,
    /// Pro Max ≈ 0.47, iPhone Duo folded ≈ 0.50, and anything iPad-sized (an iPad, iPhone Duo unfolded) ≈ 0.62 – a
    /// 220-point TV poster becomes 88–136 points. The short side doesn't change when the phone is turned, so nothing
    /// jumps on rotation. It follows the window, not the device: iPhone Duo swaps between its outer and inner display
    /// while the app runs (and UIScreen.main can name the wrong one), iPad has Split View and Stage Manager.
    /// ScaledRoot keeps it current; views redraw through the uiScale environment value.
    /// starts from the screen (right for every phone but a Duo shown on its inner display, which ScaledRoot then fixes)
    static var scale: CGFloat = fit(UIScreen.main.bounds.size)
    static func scale(for size: CGSize) -> CGFloat {
        guard size.width > 0, size.height > 0 else { return scale }
        return fit(size)
    }
    private static func fit(_ size: CGSize) -> CGFloat {
        guard size.width > 0, size.height > 0 else { return 0.42 }
        return (min(max(min(size.width, size.height) / 935, 0.38), 0.62) * 100).rounded() / 100
    }
    #endif
    /// a TV measurement for this device
    static func s(_ v: CGFloat) -> CGFloat { (v * scale).rounded() }
}

extension View {
    /// Up/down from anywhere in a row reaches the next row (tvOS focus engine); nothing to do with touch
    @ViewBuilder func tvFocusSection() -> some View {
        #if os(tvOS)
        focusSection()
        #else
        self
        #endif
    }

    /// Something the remote can land on while a page is still empty
    @ViewBuilder func tvFocusable() -> some View {
        #if os(tvOS)
        focusable()
        #else
        self
        #endif
    }

    /// The lifting card look on tvOS; a plain tappable card on iPhone/iPad
    @ViewBuilder func cardButton() -> some View {
        #if os(tvOS)
        buttonStyle(.card)
        #else
        buttonStyle(.plain)
        #endif
    }

    /// Menu/Back on the Siri Remote; on iPhone/iPad the navigation bar's back button does this already
    @ViewBuilder func onTVMenu(_ action: @escaping () -> Void) -> some View {
        #if os(tvOS)
        onExitCommand(perform: action)
        #else
        self
        #endif
    }
}

/// A row of buttons: as is on the TV and wherever it fits; on a narrow phone it scrolls sideways instead of
/// pushing the whole page wider than the screen
struct FitRow<Content: View>: View {
    @Environment(\.uiScale) private var uiScale   // redraw when the window size changes (see UI.scale)
    var spacing: CGFloat
    @ViewBuilder var content: Content

    var body: some View {
        #if os(tvOS)
        HStack(spacing: spacing) { content }
        #else
        ViewThatFits(in: .horizontal) {
            HStack(spacing: spacing) { content }
            ScrollView(.horizontal, showsIndicators: false) { HStack(spacing: spacing) { content } }
        }
        #endif
    }
}

private struct UIScaleKey: EnvironmentKey { static let defaultValue: CGFloat = UI.scale }
extension EnvironmentValues {
    /// UI.scale as an environment value: every view that sizes itself with UI.s declares it, so a new window size
    /// (folding iPhone Duo, resizing on iPad) redraws them in place – no rebuild, navigation and playback stay
    var uiScale: CGFloat {
        get { self[UIScaleKey.self] }
        set { self[UIScaleKey.self] = newValue }
    }
}

/// The app's root on iPhone/iPad: measures the window and keeps UI.scale in step with it
struct ScaledRoot<Content: View>: View {
    @ViewBuilder var content: Content
    @State private var scale = UI.scale

    var body: some View {
        #if os(tvOS)
        content
        #else
        // measured beside the layout, not around it (a GeometryReader around the TabView froze iPhone's screen)
        content
            .environment(\.uiScale, scale)
            .onGeometryChange(for: CGSize.self) { geo in
                // the whole window (safe area added back), so turning the phone doesn't change the short side
                CGSize(width: geo.size.width + geo.safeAreaInsets.leading + geo.safeAreaInsets.trailing,
                       height: geo.size.height + geo.safeAreaInsets.top + geo.safeAreaInsets.bottom)
            } action: { size in
                let s = UI.scale(for: size)
                // only a real change of window (fold/unfold, Split View) – never a redraw for a rounding wobble
                if abs(s - UI.scale) >= 0.02 { UI.scale = s; scale = s }   // the static first: the redraw reads it
            }
        #endif
    }
}
