//
//  ContructWidgetsBundle.swift
//  ContructWidgets
//
//  Created by Sinan on 17.07.2026.
//

import WidgetKit
import SwiftUI

@main
struct ContructWidgetsBundle: WidgetBundle {
    var body: some Widget {
        InboxWidget()
        ContructWidgets()
        ContructWidgetsControl()
        ContructWidgetsLiveActivity()
    }
}
