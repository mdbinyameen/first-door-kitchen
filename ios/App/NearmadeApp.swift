import SwiftUI

@main struct NearmadeApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @State private var session = Session.shared
    var body: some Scene {
        WindowGroup {
            TabView(selection: $session.tab) {
                Tab("Nearby", systemImage: "fork.knife", value: "nearby") { BrowseView() }
                Tab("Orders", systemImage: "bag", value: "orders") { SignedIn("See your orders") { OrdersView() } }
                Tab("My kitchen", systemImage: "frying.pan", value: "kitchen") { SignedIn("Sell from your kitchen", seller: true) { SellerView() } }
            }
            .tint(.beetroot)
            .sheet(isPresented: $session.openInbox) { SignedIn("Your notifications") { NotificationsView() } }
            .environment(session)
            .task(id: session.token) {
                await AppDelegate.configureAlerts()
                // Keep the in-app inbox current even when notifications are off.
                while !Task.isCancelled && session.signedIn { try? await session.loadUpdates(); try? await Task.sleep(for: .seconds(30)) }
            }
        }
    }
}

struct SignedIn<Content: View>: View {
    @Environment(Session.self) private var session
    let title: String
    let content: () -> Content
    let seller: Bool
    init(_ title: String, seller: Bool = false, @ViewBuilder content: @escaping () -> Content) {
        self.title = title; self.seller = seller; self.content = content
    }
    var body: some View {
        if session.signedIn { content() } else { NavigationStack { SignInForm(seller: seller).navigationTitle(title) } }
    }
}

struct SignInForm: View {
    var seller = false
    @Environment(Session.self) private var session
    @State private var isNew = false
    @State private var name = ""
    @State private var email = ""
    @State private var password = ""
    @State private var needsCode = false
    @State private var otp = ""
    @State private var sentTo: String?
    @State private var problem: String?

    var body: some View {
        Form {
            if seller { Section { PreviewButton(seller: true) } }
            Section {
                Picker("Account", selection: $isNew) { Text("Sign in").tag(false); Text("Create account").tag(true) }.pickerStyle(.segmented)
                if isNew { TextField("Name", text: $name).textContentType(.name) }
                TextField("Email", text: $email).textContentType(.username).keyboardType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled()
                SecureField("Password", text: $password).textContentType(isNew ? .newPassword : .password)
                if !isNew && needsCode { TextField("Authenticator code", text: $otp).keyboardType(.numberPad).textContentType(.oneTimeCode) }
            } footer: { if isNew { Text("Use at least 10 characters.") } }
            ActionButton(title: isNew ? "Create account" : "Sign in", problem: $problem) {
                do { try await session.signIn(email: email, password: password, name: isNew ? name : nil, otp: !isNew && needsCode ? otp : nil) }
                catch {
                    if !isNew && error.localizedDescription.localizedCaseInsensitiveContains("authenticator") {
                        otp = ""
                        if !needsCode { needsCode = true; return }
                    }
                    throw error
                }
            }.disabled(email.isEmpty || password.isEmpty || (isNew && name.isEmpty))
            if isNew { Section { PolicyLinks() } }
            if !isNew {
                Section { ActionButton(title: "Forgot password?", problem: $problem) { try await session.forgotPassword(email: email); sentTo = email }.disabled(email.isEmpty) }
                    footer: { if let sentTo { Text("If \(sentTo) has an account, we sent a link to choose a new password. Check your spam folder too.") } }
            }
        }.onPeach().failure($problem).onChange(of: email) { needsCode = false; otp = "" }
    }
}

extension View {
    /// Notifications and account, at the top of each tab.
    func topIcons() -> some View { modifier(TopIcons()) }
}
private struct TopIcons: ViewModifier {
    @Environment(Session.self) private var session
    @State private var notifications = false
    @State private var account = false
    private var waiting: Int { session.updates?.count { $0.state == "todo" } ?? 0 }
    func body(content: Content) -> some View {
        content.toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                Button { notifications = true } label: {
                    Image(systemName: "bell").overlay(alignment: .topTrailing) {
                        if waiting > 0 { Text("\(waiting)").font(.caption2.bold()).foregroundStyle(.white).padding(.horizontal, 5).background(.red, in: .capsule).offset(x: 9, y: -7) }
                    }
                }.accessibilityLabel(waiting > 0 ? "Notifications, \(waiting) to do" : "Notifications")
                Button("Account", systemImage: "person") { account = true }
            }
        }
        .sheet(isPresented: $notifications) { SignedIn("Your notifications") { NotificationsView() } }
        .sheet(isPresented: $account) { SignedIn("Your account") { AccountView() } }
    }
}

struct AccountView: View {
    @Environment(Session.self) private var session
    @Environment(\.dismiss) private var dismiss
    @State private var problem: String?
    @State private var deleting = false
    @State private var deleteCode = ""
    @State private var email = ""
    @State private var password = ""

    var body: some View {
        NavigationStack {
            List {
                Section { PolicyLinks() }
                NavigationLink("Two-step sign-in") { AuthenticatorForm() }
                ActionButton(title: "Sign out", problem: $problem) { try await session.endSession(everywhere: false); dismiss() }
                ActionButton(title: "Sign out everywhere", problem: $problem) { try await session.endSession(everywhere: true); dismiss() }
                Button("Delete account", systemImage: "trash", role: .destructive) { deleting = true }
            }.onPeach()
            .navigationTitle("Account").navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("Close") { dismiss() } }
            .alert("Delete your account?", isPresented: $deleting) {
                TextField("Email", text: $email).textInputAutocapitalization(.never)
                SecureField("Password", text: $password)
                TextField("Authenticator code, if enabled", text: $deleteCode).keyboardType(.numberPad)
                Button("Delete account", role: .destructive) {
                    Task { do { try await session.deleteAccount(email: email, password: password, otp: deleteCode); dismiss() } catch { problem = error.localizedDescription } }
                }
                Button("Keep account", role: .cancel) {}
            } message: { Text("This removes your details and closes your kitchen if you have one. It can't be undone.") }
            .failure($problem)
        }
    }
}

struct NotificationsView: View {
    @Environment(Session.self) private var session
    @Environment(\.dismiss) private var dismiss
    @State private var all = false
    @State private var problem: String?

    var body: some View {
        NavigationStack {
            List {
                if let updates = session.updates {
                    let todo = updates.filter { $0.state == "todo" }, doing = updates.filter { $0.state == "doing" }
                    let past = updates.filter { $0.state != "todo" && $0.state != "doing" }
                    Section {
                        HStack(spacing: 10) {
                            tally("todo", todo.count, "To do"); tally("doing", doing.count, "In progress"); tally("done", past.count { $0.state == "done" }, "Done")
                        }.listRowInsets(EdgeInsets()).listRowBackground(Color.clear)
                    }
                    if !todo.isEmpty { Section("To do") { ForEach(todo, content: row) } }
                    if !doing.isEmpty { Section("In progress") { ForEach(doing, content: row) } }
                    if !past.isEmpty {
                        Section("Earlier") {
                            ForEach(all ? past : Array(past.prefix(5)), content: row)
                            if !all && past.count > 5 { Button("Show all \(past.count)") { all = true } }
                        }
                    }
                } else { ProgressView().frame(maxWidth: .infinity) }
            }.onPeach()
            .navigationTitle("Notifications").navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("Close") { dismiss() } }
            .task { while !Task.isCancelled { await load(); try? await Task.sleep(for: .seconds(15)) } }.refreshable { await load() }
            .failure($problem)
        }
    }
    private func load() async {
        do { try await session.loadUpdates() }
        catch { if session.updates == nil && !Task.isCancelled { problem = error.localizedDescription } }
    }

    /// Colour, picture and words together, so nothing depends on seeing colour.
    private func look(_ state: String) -> (symbol: String, back: Color, front: Color) {
        switch state {
        case "todo": ("exclamationmark.circle.fill", .adaptive(0xFFB74D, 0xFFB74D), .adaptive(0x3A2100, 0x3A2100))
        case "doing": ("timer", .adaptive(0x8CCBF0, 0x8CCBF0), .adaptive(0x00304A, 0x00304A))
        case "done": ("checkmark.circle.fill", .adaptive(0x8FD6A0, 0x8FD6A0), .adaptive(0x05391A, 0x05391A))
        case "stopped": ("xmark.circle.fill", .adaptive(0xC9CED3, 0xC9CED3), .adaptive(0x2B3136, 0x2B3136))
        default: ("megaphone.fill", .adaptive(0xC9CED3, 0xC9CED3), .adaptive(0x2B3136, 0x2B3136))
        }
    }
    private func tally(_ state: String, _ count: Int, _ label: String) -> some View {
        let look = look(state)
        return VStack(alignment: .leading, spacing: 2) {
            Image(systemName: look.symbol); Text("\(count)").font(.title.bold()); Text(label).font(.subheadline.weight(.medium)).lineLimit(1).minimumScaleFactor(0.7)
        }
        .foregroundStyle(look.front).padding(14).frame(maxWidth: .infinity, alignment: .leading).background(look.back, in: .rect(cornerRadius: 20))
        .accessibilityElement(children: .ignore).accessibilityLabel("\(count) \(label)")
    }
    @ViewBuilder private func row(_ update: Update) -> some View {
        switch update.opens {
        case "order": NavigationLink { OrderView(orderId: update.orderId ?? "") } label: { line(update) }
        case "kitchenOrder": NavigationLink { KitchenOrderPage(orderId: update.orderId ?? "") } label: { line(update) }
        case "kitchen": Button { session.tab = "kitchen"; dismiss() } label: { line(update) }.tint(.primary)
        default: line(update)
        }
    }
    private func line(_ update: Update) -> some View {
        let look = look(update.state)
        return HStack(spacing: 12) {
            Image(systemName: look.symbol).foregroundStyle(look.front).frame(width: 38, height: 38).background(look.back, in: .circle)
            VStack(alignment: .leading, spacing: 2) {
                Text(update.title).fontWeight(.semibold)
                if update.state == "news" { Text(update.label).font(.subheadline).foregroundStyle(.secondary) }
                if let due = update.dueAt.flatMap({ try? Date($0, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)) }) {
                    Text(due, format: .dateTime.weekday().day().month().hour().minute()).font(.subheadline).foregroundStyle(.secondary)
                }
            }
            Spacer(minLength: 0)
            VStack(alignment: .trailing, spacing: 4) {
                if let pence = update.amountPence { Text(pounds(pence) + (update.payWith == "cash" ? " cash" : update.payWith == "card" ? " card" : "")).font(.subheadline.weight(.medium)) }
                if update.state != "news" { Text(update.label).font(.footnote.weight(.semibold)).multilineTextAlignment(.center).foregroundStyle(look.front).padding(.horizontal, 10).padding(.vertical, 4).background(look.back, in: .capsule) }
            }
        }.accessibilityElement(children: .combine)
    }
}

/// Opens one of the kitchen's orders from its id.
struct KitchenOrderPage: View {
    @Environment(Session.self) private var session
    let orderId: String
    @State private var order: Order?
    @State private var problem: String?
    var body: some View {
        Group {
            if let order { SellerOrderView(order: order) }
            else if let problem {
                ContentUnavailableView {
                    Label("Couldn’t open order", systemImage: "bag")
                } description: { Text(problem) } actions: { Button("Try again") { Task { await load() } } }
            } else { ProgressView() }
        }.task { if order == nil { await load() } }
    }
    private func load() async {
        problem = nil
        do { order = try await session.call("get_kitchen_order", ["orderId": orderId]) }
        catch { if !Task.isCancelled { problem = error.localizedDescription } }
    }
}
