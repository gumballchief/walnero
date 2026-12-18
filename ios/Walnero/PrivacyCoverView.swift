import SwiftUI

/// What the app switcher (and the app in the background) shows instead of the wallet: Walnero's opening screen, the bloom
/// art with the white W in the middle and the name at the bottom. Nothing private shows, and it still looks like Walnero.
/// Laid out like the approved opening screen (440 x 956): W centred, 176 wide; name 64 from the bottom.
/// Pictures in Assets: CoverArt (the art, cropped as on the opening screen), CoverMark (the real white W), CoverName.
struct PrivacyCoverView: View {
    var body: some View {
        Color.black
            .overlay(Image("CoverArt").resizable().scaledToFill())
            .overlay(Image("CoverMark").resizable().scaledToFit().frame(width: 176))
            .overlay(alignment: .bottom) {
                // The name picture has 3 points of room under the letters, so 61 puts the letters 64 from the bottom.
                Image("CoverName").resizable().scaledToFit().frame(width: 88, height: 28).padding(.bottom, 61)
            }
            .clipped()
            .ignoresSafeArea()
            .accessibilityElement(children: .ignore)
            .accessibilityIdentifier("privacy-cover")
    }
}
