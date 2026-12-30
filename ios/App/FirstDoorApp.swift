import SwiftUI

@main struct FirstDoorApp: App {
    @State private var session = Session.shared
    var body: some Scene {
        WindowGroup {
            TabView {
                Tab("Nearby", systemImage: "door.left.hand.closed") { BrowseView() }
                Tab("Orders", systemImage: "bag") { SignedIn("See your orders") { OrdersView() } }
                Tab("My kitchen", systemImage: "frying.pan") { SignedIn("Sell from your kitchen") { SellerView() } }
                Tab("Account", systemImage: "person") { SignedIn("Your account") { AccountView() } }
            }
            .tint(.doorBlue)
            .environment(session)
        }
    }
}

struct SignedIn<Content: View>: View {
    @Environment(Session.self) private var session
    let title: String
    let content: () -> Content
    init(_ title: String, @ViewBuilder content: @escaping () -> Content) { self.title = title; self.content = content }
    var body: some View {
        if session.signedIn { content() } else { NavigationStack { SignInForm().navigationTitle(title) } }
    }
}

struct SignInForm: View {
    @Environment(Session.self) private var session
    @State private var isNew = false
    @State private var name = ""
    @State private var email = ""
    @State private var password = ""
    @State private var problem: String?

    var body: some View {
        Form {
            Section {
                Picker("Account", selection: $isNew) { Text("Sign in").tag(false); Text("Create account").tag(true) }.pickerStyle(.segmented)
                if isNew { TextField("Name", text: $name).textContentType(.name) }
                TextField("Email", text: $email).textContentType(.username).keyboardType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled()
                SecureField("Password", text: $password).textContentType(isNew ? .newPassword : .password)
            } footer: { if isNew { Text("Use at least 10 characters.") } }
            ActionButton(title: isNew ? "Create account" : "Sign in", problem: $problem) {
                try await session.signIn(email: email, password: password, name: isNew ? name : nil)
            }.disabled(email.isEmpty || password.isEmpty || (isNew && name.isEmpty))
        }.failure($problem)
    }
}

struct AccountView: View {
    @Environment(Session.self) private var session
    @State private var notices: [Notice] = []
    @State private var problem: String?
    @State private var deleting = false
    @State private var email = ""
    @State private var password = ""

    var body: some View {
        NavigationStack {
            List {
                Section("Updates") {
                    if notices.isEmpty { Text("Order updates and last calls from kitchens you follow appear here.").foregroundStyle(.secondary) }
                    ForEach(notices) { notice in
                        VStack(alignment: .leading) {
                            Text(notice.title).font(.headline)
                            Text(notice.body)
                            Text(Date(timeIntervalSince1970: notice.createdAt / 1000), format: .relative(presentation: .named)).font(.footnote).foregroundStyle(.secondary)
                        }
                    }
                }
                Section {
                    Button("Sign out") { session.signOut() }
                    Button("Delete account", role: .destructive) { deleting = true }
                }
            }
            .navigationTitle("Account")
            .task { await load() }.refreshable { await load() }
            .alert("Delete your account?", isPresented: $deleting) {
                TextField("Email", text: $email).textInputAutocapitalization(.never)
                SecureField("Password", text: $password)
                Button("Delete account", role: .destructive) {
                    Task { do { try await session.deleteAccount(email: email, password: password) } catch { problem = error.localizedDescription } }
                }
                Button("Keep account", role: .cancel) {}
            } message: { Text("This removes your details and closes your kitchen if you have one. It can't be undone.") }
            .failure($problem)
        }
    }
    private func load() async {
        do { let list: NoticeList = try await session.call("list_notifications"); notices = list.notifications }
        catch is CancellationError {} catch { problem = error.localizedDescription }
    }
}
