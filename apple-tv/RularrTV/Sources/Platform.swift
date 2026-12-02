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
    /// From the screen's short side, so every model gets the same look: iPhone SE/mini ≈ 0.40, iPhone ≈ 0.42,
    /// Pro Max ≈ 0.47, and anything iPad-sized (an iPad, an unfolded foldable) ≈ 0.62 – a 220-point TV poster becomes
    /// 88–136 points. The short side doesn't change when the phone is turned, so nothing jumps on rotation.
    static let scale: CGFloat = {
        let b = UIScreen.main.bounds
        return min(max(min(b.width, b.height) / 935, 0.38), 0.62)
    }()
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
