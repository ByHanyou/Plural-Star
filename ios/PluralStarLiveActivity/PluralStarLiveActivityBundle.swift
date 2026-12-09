import SwiftUI
import WidgetKit

@main
struct PluralStarLiveActivityBundle: WidgetBundle {
  var body: some Widget {
    PluralStarLiveActivityWidget()
    PluralStarFriendsActivityWidget()
  }
}
