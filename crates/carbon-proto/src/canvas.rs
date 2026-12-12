use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CanvasRequest {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    pub project: String,
    pub folder: String,
    pub canvas: Option<String>,
    pub revision: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub viewport: Option<[u16; 2]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub board_size: Option<[u16; 2]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub board_font: Option<String>,
    pub command: CanvasCommand,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "clap", derive(clap::Args))]
pub struct ImportSvg {
    pub page: String,
    #[cfg_attr(feature = "clap", arg(long))]
    pub parent: Option<String>,
    #[cfg_attr(
        feature = "clap",
        arg(long, default_value_t = 0.0, allow_negative_numbers = true)
    )]
    pub x: f64,
    #[cfg_attr(
        feature = "clap",
        arg(long, default_value_t = 0.0, allow_negative_numbers = true)
    )]
    pub y: f64,
    #[cfg_attr(feature = "clap", arg(long))]
    pub markup: Option<String>,
    #[serde(skip)]
    #[cfg_attr(feature = "clap", arg(long, conflicts_with = "markup"))]
    pub file: Option<String>,
    #[serde(skip)]
    #[cfg_attr(feature = "clap", arg(value_parser = ["-"], conflicts_with_all = ["file", "markup"]))]
    pub stdin: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "clap", derive(clap::Args))]
pub struct ExportSvg {
    pub id: String,
    #[serde(skip)]
    #[cfg_attr(feature = "clap", arg(long))]
    pub out: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "clap", derive(clap::Subcommand))]
#[serde(tag = "group", content = "args", rename_all = "kebab-case")]
pub enum CanvasCommand {
    /// Generate an image with a normal task in the selected agent.
    Generate {
        prompt: String,
        /// This starts a normal task with the selected agent, using its usual tools and permissions in this project, just as if you started it yourself.
        /// The agent's plan usage or connected provider charges apply.
        #[serde(default)]
        #[cfg_attr(feature = "clap", arg(long))]
        accept_plan_usage: bool,
        #[cfg_attr(feature = "clap", arg(long, requires = "fill"))]
        layer: Option<String>,
        #[cfg_attr(feature = "clap", arg(long, requires = "layer"))]
        fill: Option<String>,
    },
    /// Check families on the owning server, or list this canvas's text families.
    Fonts {
        #[cfg_attr(feature = "clap", arg(required_unless_present = "used", conflicts_with = "used"))]
        families: Vec<String>,
        #[cfg_attr(feature = "clap", arg(long))]
        used: bool,
    },
    /// Import a selected Figma frame as editable layers.
    ImportFigma { page: String, url: String },
    /// Store a Figma personal access token through the session's secret card.
    ConnectFigma,
    /// Save a generated PNG through Carbon and place it on the canvas.
    StoreGenerated {
        #[cfg_attr(feature = "clap", arg(long))]
        page: String,
        #[serde(skip)]
        #[cfg_attr(feature = "clap", arg(long, required = true))]
        file: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[cfg_attr(feature = "clap", arg(skip))]
        image: Option<String>,
        #[cfg_attr(feature = "clap", arg(long, requires = "fill"))]
        layer: Option<String>,
        #[cfg_attr(feature = "clap", arg(long, requires = "layer"))]
        fill: Option<String>,
    },
    /// Import SVG artwork as editable vector layers.
    ImportSvg(ImportSvg),
    /// Export the selected layer and descendants.
    ExportSvg(ExportSvg),
    /// Export a layer subtree as React JSX.
    ExportJsx {
        id: String,
        #[cfg_attr(feature = "clap", arg(long))]
        #[serde(default)]
        no_ids: bool,
        #[cfg_attr(feature = "clap", arg(long))]
        #[serde(default)]
        tailwind: bool,
        #[serde(skip)]
        #[cfg_attr(feature = "clap", arg(long))]
        out: Option<String>,
    },
    /// Read computed CSS for one or more layers.
    Styles {
        #[cfg_attr(feature = "clap", arg(required = true, num_args = 1..))]
        ids: Vec<String>,
    },
    /// Save the original image from a fill.
    FillImage {
        id: String,
        #[cfg_attr(feature = "clap", arg(long))]
        effect: Option<String>,
        #[serde(skip)]
        #[cfg_attr(feature = "clap", arg(long))]
        out: String,
    },
    /// Render a layer and print the PNG path.
    Screenshot {
        id: String,
        #[cfg_attr(feature = "clap", arg(long, default_value_t = 1, value_parser = clap::value_parser!(u8).range(1..=2)))]
        scale: u8,
        #[serde(skip)]
        #[cfg_attr(feature = "clap", arg(long))]
        out: Option<String>,
    },
    /// Export one layer to PNG or one or more layers to PDF.
    Export {
        #[cfg_attr(feature = "clap", arg(required_unless_present = "page", conflicts_with = "page"))]
        layers: Vec<String>,
        #[cfg_attr(feature = "clap", arg(long))]
        page: Option<String>,
        #[cfg_attr(feature = "clap", arg(long, value_parser = ["png", "pdf"]))]
        format: String,
        #[cfg_attr(feature = "clap", arg(long, default_value_t = 1.0))]
        scale: f64,
        #[serde(skip)]
        #[cfg_attr(feature = "clap", arg(long))]
        out: String,
    },
    /// List attached projects that can own canvases.
    Projects,
    /// Attach the selected project to Carbon.
    Attach,
    /// List canvases and folders in the attached project.
    List {
        #[cfg_attr(feature = "clap", arg(long))]
        archived: bool,
    },
    /// Find canvases by name or folder.
    Search {
        query: String,
        #[cfg_attr(feature = "clap", arg(long))]
        archived: bool,
    },
    /// Create a canvas in the target folder.
    Create,
    /// Create a child folder.
    Folder { name: String },
    /// Move the target canvas into a folder.
    Move { destination: String },
    /// Give the target canvas a new name. Its file is renamed on disk.
    Rename { name: String },
    /// Archive the target canvas.
    Archive,
    /// Restore the target canvas to its original folder.
    Restore,
    /// Read the current document and its revision.
    Read,
    /// Undo the latest CLI document edit on this server.
    Undo,
    /// Reapply the last undone CLI edit.
    Redo,
    /// Show layer edits in the open frame before committing them together.
    Preview {
        /// Owning Carbon session. Defaults to the calling agent.
        #[cfg_attr(feature = "clap", arg(long))]
        session: Option<String>,
        #[cfg_attr(feature = "clap", command(subcommand))]
        action: PreviewAction,
    },
    /// Manage canvas pages.
    #[cfg_attr(feature = "clap", command(subcommand))]
    Page(PageAction),
    /// Edit frames, rectangles, text, layout and typography.
    #[cfg_attr(feature = "clap", command(subcommand))]
    Layer(LayerAction),
    /// Manage layer effects, images and gradient stops.
    #[cfg_attr(feature = "clap", command(subcommand))]
    Effect(EffectAction),
    /// Manage theme tokens and their links.
    #[cfg_attr(feature = "clap", command(subcommand))]
    Token(TokenAction),
    /// Draw or erase freehand markup.
    #[cfg_attr(feature = "clap", command(subcommand))]
    Stroke(StrokeAction),
    /// Manage pinned comments.
    #[cfg_attr(feature = "clap", command(subcommand))]
    Comment(CommentAction),
    /// Control the open Carbon desktop window.
    #[cfg_attr(feature = "clap", command(subcommand))]
    View(ViewAction),
    /// Control the active canvas conversation.
    #[cfg_attr(feature = "clap", command(subcommand))]
    Chat(ChatAction),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "clap", derive(clap::Subcommand))]
#[serde(tag = "op", content = "args", rename_all = "kebab-case")]
pub enum PreviewAction {
    /// Import SVG artwork as editable vector layers.
    ImportSvg(ImportSvg),
    /// Export the selected layer and descendants.
    ExportSvg(ExportSvg),
    /// Render a layer and print the PNG path.
    Screenshot {
        id: String,
        #[cfg_attr(feature = "clap", arg(long, default_value_t = 1, value_parser = clap::value_parser!(u8).range(1..=2)))]
        scale: u8,
        #[serde(skip)]
        #[cfg_attr(feature = "clap", arg(long))]
        out: Option<String>,
    },
    /// Read this session's draft, or the saved canvas before its first edit.
    Read,
    /// Preview a layer edit and return its layer ID.
    #[cfg_attr(feature = "clap", command(subcommand))]
    Layer(LayerAction),
    /// Preview a layer effect.
    #[cfg_attr(feature = "clap", command(subcommand))]
    Effect(EffectAction),
    /// Commit all pending preview edits as one undoable change.
    Save,
    /// Discard this session's unsaved preview.
    Cancel,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "clap", derive(clap::Subcommand))]
#[serde(tag = "op", rename_all = "kebab-case")]
pub enum PageAction {
    /// List pages.
    List,
    /// Create a page.
    Add { name: String },
    /// Move a page to a position in the displayed list.
    #[cfg_attr(feature = "clap", command(group(clap::ArgGroup::new("position").required(true).args(["before", "after", "index"]))))]
    Move {
        id: String,
        #[cfg_attr(feature = "clap", arg(long))]
        before: Option<String>,
        #[cfg_attr(feature = "clap", arg(long))]
        after: Option<String>,
        #[cfg_attr(feature = "clap", arg(long))]
        index: Option<usize>,
    },
    /// Set the decorative icon or clear it with none.
    Icon { id: String, icon: String },
    /// Manage separators in the page list.
    #[cfg_attr(feature = "clap", command(subcommand))]
    Divider(DividerAction),
    /// Rename a page.
    Rename { id: String, name: String },
    /// Set the page background and optional opacity, including token references.
    Paint {
        id: String,
        background: String,
        #[cfg_attr(feature = "clap", arg(long))]
        opacity: Option<String>,
    },
    /// Remove a page and its layers, retaining at least one page.
    Remove { id: String },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "clap", derive(clap::Subcommand))]
#[serde(tag = "action", rename_all = "kebab-case")]
pub enum DividerAction {
    Add {
        #[cfg_attr(feature = "clap", arg(long))]
        after: Option<String>,
    },
    Remove { id: String },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "clap", derive(clap::Subcommand))]
#[serde(tag = "op", rename_all = "kebab-case")]
pub enum LayerAction {
    /// Copy a layer subtree and return its fresh IDs for each copy.
    Duplicate {
        id: String,
        #[cfg_attr(feature = "clap", arg(long, default_value_t = 1, value_parser = clap::value_parser!(u16).range(1..)))]
        count: u16,
        #[cfg_attr(feature = "clap", arg(long))]
        parent: Option<String>,
        #[cfg_attr(feature = "clap", arg(long, requires = "y", conflicts_with = "offset", allow_negative_numbers = true))]
        x: Option<f64>,
        #[cfg_attr(feature = "clap", arg(long, requires = "x", allow_negative_numbers = true))]
        y: Option<f64>,
        #[cfg_attr(feature = "clap", arg(long, value_name = "DX,DY", allow_hyphen_values = true))]
        offset: Option<String>,
    },
    /// Import a styled HTML or JSX group as editable layers, or replace a layer with one.
    Html {
        /// The page to add to. With --replace, the replaced layer's page.
        #[cfg_attr(feature = "clap", arg(required_unless_present = "replace"))]
        page: Option<String>,
        #[cfg_attr(feature = "clap", arg(long, conflicts_with = "replace"))]
        parent: Option<String>,
        /// Replace this layer and its children, in the same place among its siblings. Elements
        /// carrying the id of a layer in that subtree keep the layer.
        #[cfg_attr(feature = "clap", arg(long, value_name = "ID"))]
        #[serde(default, skip_serializing_if = "Option::is_none")]
        replace: Option<String>,
        #[cfg_attr(feature = "clap", arg(long))]
        markup: Option<String>,
        #[serde(skip)]
        #[cfg_attr(feature = "clap", arg(long, conflicts_with = "markup"))]
        file: Option<String>,
        #[serde(skip)]
        #[cfg_attr(feature = "clap", arg(value_parser = ["-"], conflicts_with_all = ["file", "markup"]))]
        stdin: Option<String>,
    },
    /// Draw a toolbar shape. Width and height are signed drag distances.
    Shape {
        #[cfg_attr(feature = "clap", arg(value_parser = ["Line", "Arrow", "Ellipse", "Polygon", "Star"]))]
        kind: String,
        page: String,
        #[cfg_attr(feature = "clap", arg(long))]
        parent: Option<String>,
        #[cfg_attr(
            feature = "clap",
            arg(long, default_value_t = 0., allow_negative_numbers = true)
        )]
        x: f64,
        #[cfg_attr(
            feature = "clap",
            arg(long, default_value_t = 0., allow_negative_numbers = true)
        )]
        y: f64,
        #[cfg_attr(feature = "clap", arg(long, allow_negative_numbers = true))]
        width: Option<f64>,
        #[cfg_attr(feature = "clap", arg(long, allow_negative_numbers = true))]
        height: Option<f64>,
        #[cfg_attr(feature = "clap", arg(long))]
        count: Option<u16>,
    },
    /// Set polygon sides or star points (3–1024).
    ShapeCount { id: String, count: u16 },
    /// Draw an editable Pen path using parent-relative SVG coordinates.
    Pen {
        page: String,
        path: String,
        #[cfg_attr(feature = "clap", arg(long))]
        parent: Option<String>,
    },
    /// Fit a pencil stroke through a JSON array of parent-relative [x,y] samples.
    Pencil {
        page: String,
        points: String,
        #[cfg_attr(feature = "clap", arg(long))]
        parent: Option<String>,
        #[cfg_attr(feature = "clap", arg(long, default_value_t = 1.))]
        zoom: f64,
    },
    /// Import an image, video or SVG file from the attached project.
    Media {
        page: String,
        path: String,
        #[cfg_attr(feature = "clap", arg(long))]
        parent: Option<String>,
        #[cfg_attr(feature = "clap", arg(long, allow_negative_numbers = true))]
        x: Option<f64>,
        #[cfg_attr(feature = "clap", arg(long, allow_negative_numbers = true))]
        y: Option<f64>,
    },
    /// Read editable vector anchors and their control handles.
    Points { id: String },
    /// Edit a local anchor. Move and handles take absolute X Y, split takes a fraction.
    Point {
        id: String,
        #[cfg_attr(feature = "clap", arg(value_parser = ["move", "split", "toggle", "remove", "handle-in", "handle-out"]))]
        operation: String,
        subpath: usize,
        index: usize,
        #[cfg_attr(feature = "clap", arg(allow_negative_numbers = true))]
        x: Option<f64>,
        #[cfg_attr(feature = "clap", arg(allow_negative_numbers = true))]
        y: Option<f64>,
        #[cfg_attr(feature = "clap", arg(long))]
        independent: bool,
    },
    /// Set a vector fill rule.
    FillRule {
        id: String,
        #[cfg_attr(feature = "clap", arg(value_parser = ["nonzero", "evenodd"]))]
        rule: String,
    },
    /// Rotate by an angle in degrees.
    Rotate {
        id: String,
        #[cfg_attr(feature = "clap", arg(allow_negative_numbers = true))]
        angle: f64,
    },
    /// Mirror a vector across its horizontal or vertical axis.
    Flip {
        id: String,
        #[cfg_attr(feature = "clap", arg(value_parser = ["horizontal", "vertical"]))]
        direction: String,
    },
    /// Align the rotated layer bounds inside its free-layout parent.
    Align {
        id: String,
        #[cfg_attr(feature = "clap", arg(value_parser = ["left", "center-x", "right", "top", "center-y", "bottom"]))]
        edge: String,
    },
    /// Set frame flow. Free preserves child positions and sizes from the renderer.
    Flow {
        id: String,
        #[cfg_attr(feature = "clap", arg(value_parser = ["free", "vertical", "horizontal", "grid"]))]
        mode: String,
        #[cfg_attr(feature = "clap", arg(long))]
        columns: Option<u8>,
    },
    /// Edit an inspector gap. Auto distributes children along a flex frame's main axis.
    Gap {
        id: String,
        #[cfg_attr(feature = "clap", arg(value_parser = ["main","row","column"]))]
        axis: String,
        value: String,
    },
    /// Edit one side or a pair of padding values, retaining the other sides.
    Padding {
        id: String,
        #[cfg_attr(feature = "clap", arg(value_parser = ["all","horizontal","vertical","left","right","top","bottom"]))]
        side: String,
        value: String,
    },
    /// Choose a physical column and row on the auto-layout alignment pad.
    LayoutAlign {
        id: String,
        #[cfg_attr(feature = "clap", arg(value_parser = ["start", "center", "end"]))]
        horizontal: String,
        #[cfg_attr(feature = "clap", arg(value_parser = ["start", "center", "end"]))]
        vertical: String,
    },
    /// Set inspector sizing. Fixed captures the rendered size on that axis.
    Sizing {
        id: String,
        #[cfg_attr(feature = "clap", arg(value_parser = ["width", "height"]))]
        axis: String,
        #[cfg_attr(feature = "clap", arg(value_parser = ["fixed", "hug", "fill"]))]
        mode: String,
    },
    /// Read rendered dimensions and coordinates relative to the parent padding edge.
    Measure { id: String },
    /// List visible selection colors, including gradient stops and token references.
    Colors { id: String },
    /// Set the alpha of a selection color across the layer subtree.
    ColorOpacity {
        id: String,
        color: String,
        percent: f64,
    },
    /// Set the uniform corner radius and clear individual corner overrides.
    Radius { id: String, value: String },
    /// List frame size presets.
    Presets,
    /// Apply a named size preset to a frame.
    Preset { id: String, name: String },
    /// Outline layers from a root or page. Root layers have depth zero.
    Tree {
        #[cfg_attr(feature = "clap", arg(conflicts_with = "page"))]
        id: Option<String>,
        #[cfg_attr(feature = "clap", arg(long))]
        page: Option<String>,
        #[cfg_attr(feature = "clap", arg(long))]
        depth: Option<u32>,
    },
    /// Search layers using all supplied filters.
    Find {
        #[cfg_attr(feature = "clap", arg(long))]
        name: Option<String>,
        #[cfg_attr(feature = "clap", arg(long))]
        kind: Option<String>,
        #[cfg_attr(feature = "clap", arg(long))]
        text: Option<String>,
        #[cfg_attr(feature = "clap", arg(long))]
        page: Option<String>,
        #[cfg_attr(feature = "clap", arg(long))]
        within: Option<String>,
    },
    /// Inspect one layer, including its text runs, and its immediate relationships.
    Info { id: String },
    /// List layers on a page or directly under a parent.
    List {
        #[cfg_attr(feature = "clap", arg(long))]
        page: Option<String>,
        #[cfg_attr(feature = "clap", arg(long))]
        parent: Option<String>,
    },
    /// Create a Frame, Rectangle, Text, Vector or React layer. React starts from a starter component.
    Add {
        kind: String,
        page: String,
        /// SVG path data, required for Vector layers.
        #[cfg_attr(feature = "clap", arg(long))]
        path: Option<String>,
        #[cfg_attr(feature = "clap", arg(long))]
        parent: Option<String>,
        #[cfg_attr(feature = "clap", arg(long, allow_negative_numbers = true))]
        x: Option<f64>,
        #[cfg_attr(feature = "clap", arg(long, allow_negative_numbers = true))]
        y: Option<f64>,
        #[cfg_attr(feature = "clap", arg(long))]
        name: Option<String>,
    },
    /// Replace the geometry of a Vector layer.
    Path { id: String, d: String },
    /// Replace a React layer's TSX source. Its default export is the component.
    Code {
        id: String,
        /// Source as a string. Prefer --file for anything longer than a line.
        #[cfg_attr(feature = "clap", arg(long))]
        code: Option<String>,
        /// Read the source from a file on this machine.
        #[serde(skip)]
        #[cfg_attr(feature = "clap", arg(long, conflicts_with = "code"))]
        file: Option<String>,
        /// Pass - to read the source from stdin.
        #[serde(skip)]
        #[cfg_attr(feature = "clap", arg(value_parser = ["-"], conflicts_with_all = ["file", "code"]))]
        stdin: Option<String>,
    },
    /// Set or clear CSS loaded beside a React layer's component.
    Css {
        id: String,
        #[cfg_attr(feature = "clap", arg(long))]
        css: Option<String>,
        /// Read the CSS from a file on this machine.
        #[serde(skip)]
        #[cfg_attr(feature = "clap", arg(long, conflicts_with = "css"))]
        file: Option<String>,
        /// Pass - to read the CSS from stdin.
        #[serde(skip)]
        #[cfg_attr(feature = "clap", arg(value_parser = ["-"], conflicts_with_all = ["file", "css"]))]
        stdin: Option<String>,
        /// Remove the layer's CSS.
        #[serde(default)]
        #[cfg_attr(feature = "clap", arg(long, conflicts_with_all = ["css", "file", "stdin"]))]
        clear: bool,
    },
    /// Rename a layer.
    Rename { id: String, name: String },
    /// Set text content.
    Text {
        id: String,
        text: String,
        #[cfg_attr(feature = "clap", arg(long))]
        runs: Option<String>,
    },
    /// A separate wire action, so a build without text runs refuses it rather than saving plain text.
    #[cfg_attr(feature = "clap", command(skip))]
    StyledText { id: String, text: String, runs: String },
    /// Apply a JSON style object to a half-open UTF-16 range.
    TextRange {
        id: String,
        start: usize,
        end: usize,
        style: String,
    },
    /// Position a layer in its parent.
    Move {
        id: String,
        #[cfg_attr(feature = "clap", arg(allow_negative_numbers = true))]
        x: f64,
        #[cfg_attr(feature = "clap", arg(allow_negative_numbers = true))]
        y: f64,
    },
    /// Move a layer by an offset.
    Nudge {
        id: String,
        #[cfg_attr(feature = "clap", arg(allow_negative_numbers = true))]
        dx: f64,
        #[cfg_attr(feature = "clap", arg(allow_negative_numbers = true))]
        dy: f64,
    },
    /// Set layer width and height using CSS lengths.
    Resize {
        id: String,
        width: String,
        height: String,
    },
    /// Place a layer inside a frame or at the page root.
    Parent { id: String, parent: Option<String> },
    /// Set PROPERTY VALUE or several PROPERTY=VALUE pairs.
    Style {
        id: String,
        property: String,
        value: Option<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        pairs: Vec<String>,
    },
    /// Replace a selection color throughout a layer subtree.
    ReplaceColor {
        id: String,
        old: String,
        new: String,
    },
    /// Remove a layer and its descendants.
    Remove { id: String },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "clap", derive(clap::Subcommand))]
#[serde(tag = "op", rename_all = "kebab-case")]
pub enum EffectAction {
    /// Move a paint or effect within its inspector section.
    Reorder {
        layer: String,
        id: String,
        index: usize,
    },
    /// Set fill opacity or the alpha of a stroke paint (0–100).
    Opacity {
        layer: String,
        id: String,
        percent: f64,
    },
    /// Switch between drop and inner shadow, or layer and backdrop filter.
    Kind {
        layer: String,
        id: String,
        kind: String,
    },
    /// List a layer's effects.
    List { layer: String },
    /// Add an effect at the front of the stack.
    Add { layer: String, kind: String },
    /// Set an effect field, including a token reference.
    Set {
        layer: String,
        id: String,
        field: String,
        value: String,
    },
    /// Use an image from the attached project for a fill.
    Image {
        layer: String,
        id: String,
        path: String,
    },
    /// Enable the effect.
    Enable { layer: String, id: String },
    /// Disable the effect.
    Disable { layer: String, id: String },
    /// Move an effect to a zero-based index.
    Move {
        layer: String,
        id: String,
        index: usize,
    },
    /// Remove an effect.
    Remove { layer: String, id: String },
    /// Add a gradient stop.
    AddStop {
        layer: String,
        id: String,
        color: String,
        at: String,
    },
    /// Edit a gradient stop.
    SetStop {
        layer: String,
        id: String,
        stop: String,
        color: String,
        at: String,
    },
    /// Remove a gradient stop.
    RemoveStop {
        layer: String,
        id: String,
        stop: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "clap", derive(clap::Subcommand))]
#[serde(tag = "op", rename_all = "kebab-case")]
pub enum TokenAction {
    /// List or search tokens.
    List {
        #[cfg_attr(feature = "clap", arg(long))]
        query: Option<String>,
    },
    /// Create a token.
    Add {
        kind: String,
        name: String,
        value: String,
    },
    /// Rename a token.
    Rename { id: String, name: String },
    /// Update a token and all linked values.
    Set { id: String, value: String },
    /// Copy a token.
    Duplicate { id: String },
    /// Link a token to a layer style property.
    Apply {
        id: String,
        layer: String,
        property: String,
    },
    /// Remove a token and retain the resolved values on linked elements.
    Remove { id: String },
    /// Import tokens from DESIGN.md in this or another attached project.
    Import {
        path: String,
        #[cfg_attr(feature = "clap", arg(long))]
        source_project: Option<String>,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "clap", derive(clap::Subcommand))]
#[serde(tag = "op", rename_all = "kebab-case")]
pub enum StrokeAction {
    /// List strokes on a page.
    List { page: String },
    /// Draw a stroke using a JSON array of [x,y] points.
    Draw { page: String, points: String },
    /// Erase one stroke.
    Erase { page: String, id: String },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "clap", derive(clap::Subcommand))]
#[serde(tag = "op", rename_all = "kebab-case")]
pub enum CommentAction {
    /// List threads across the canvas, optionally scoped to a page.
    List {
        page: Option<String>,
        #[cfg_attr(feature = "clap", arg(long, value_parser = ["open", "resolved", "all"]))]
        status: Option<String>,
    },
    /// Read the entire thread.
    Show {
        id: String,
        #[cfg_attr(feature = "clap", arg(long))]
        page: Option<String>,
    },
    /// Append a message to a thread.
    Reply {
        id: String,
        text: String,
        #[cfg_attr(feature = "clap", arg(long))]
        page: Option<String>,
    },
    /// Mark the feedback as addressed.
    Resolve {
        id: String,
        #[cfg_attr(feature = "clap", arg(long))]
        page: Option<String>,
    },
    /// Return the thread to open feedback.
    Reopen {
        id: String,
        #[cfg_attr(feature = "clap", arg(long))]
        page: Option<String>,
    },
    /// Save a pinned comment.
    Add {
        page: String,
        #[cfg_attr(feature = "clap", arg(allow_negative_numbers = true))]
        x: f64,
        #[cfg_attr(feature = "clap", arg(allow_negative_numbers = true))]
        y: f64,
        text: String,
    },
    /// Edit a pinned comment.
    Edit {
        page: String,
        id: String,
        text: String,
    },
    /// Remove a pinned comment.
    Remove { page: String, id: String },
    /// Send a visible page pin with its snapshot to the active canvas conversation.
    Send { id: String },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "clap", derive(clap::Subcommand))]
#[serde(tag = "op", rename_all = "kebab-case")]
pub enum ViewAction {
    /// Move the floating toolbar within its track. Each coordinate ranges from 0 to 1.
    Toolbar { x: f64, y: f64 },
    /// Add an Ask screenshot to the conversation draft. Supply a board point, region, or no coordinates for the whole board.
    Annotate {
        note: String,
        #[cfg_attr(feature = "clap", arg(long, requires = "y"))]
        x: Option<f64>,
        #[cfg_attr(feature = "clap", arg(long, requires = "x"))]
        y: Option<f64>,
        #[cfg_attr(feature = "clap", arg(long, requires_all = ["x", "height"]))]
        width: Option<f64>,
        #[cfg_attr(feature = "clap", arg(long, requires = "width"))]
        height: Option<f64>,
    },
    /// Select the open board renderer.
    Renderer {
        #[cfg_attr(feature = "clap", arg(value_parser = ["Graphics", "DOM", "Compare"]))]
        renderer: String,
    },
    /// Search the visible Theme token list.
    TokenSearch { query: String },
    /// Open a token editor, or dismiss it when no ID is given.
    Token { id: Option<String> },
    /// Resize the sidebar or conversation panel in pixels.
    Width { panel: String, pixels: usize },
    /// Show every project's canvases.
    AllProjects,
    /// Refresh the library from disk.
    Refresh,
    /// Inspect the visible workspace, open tabs and current editor state.
    State,
    /// List the layers selected in the open editor, with their names, kinds and parents.
    Selection,
    /// Open the library at the selected project and folder.
    Library {
        #[cfg_attr(feature = "clap", arg(long))]
        archived: bool,
    },
    /// Search the visible library.
    Search { query: String },
    /// Switch the library to grid or list.
    Layout { layout: String },
    /// Open or select the target canvas tab.
    Open,
    /// Close the target canvas tab.
    Close,
    /// Navigate to the previous location.
    Back,
    /// Navigate to the next location.
    Forward,
    /// Activate a canvas page.
    Page { id: String },
    /// Select a layer or clear the selection.
    Select { id: Option<String> },
    /// Choose Select, Hand, Frame, Rectangle, Line, Arrow, Ellipse, Polygon, Star, Text, Pen, Pencil or Ask.
    Tool { tool: String },
    /// Switch to Design or Theme.
    Mode { mode: String },
    /// Set the viewport translation in pixels.
    Pan {
        #[cfg_attr(feature = "clap", arg(allow_negative_numbers = true))]
        x: f64,
        #[cfg_attr(feature = "clap", arg(allow_negative_numbers = true))]
        y: f64,
    },
    /// Zoom around the board center. One means 100 percent.
    Zoom {
        #[cfg_attr(feature = "clap", arg(allow_negative_numbers = true))]
        factor: f64,
    },
    /// Fit layers to the board.
    Fit,
    /// Show or hide inspector, sidebar, chat or pages.
    Panel { panel: String, visibility: String },
    /// Expand or collapse a layer.
    Tree { id: String, visibility: String },
    /// Undo an editor edit.
    Undo,
    /// Redo an editor edit.
    Redo,
    /// Flush pending editor changes.
    Save,
    /// Discard unsaved editor changes and reload the saved document.
    Reload,
    /// Resolve a save conflict using the editor's copy.
    KeepMine,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "clap", derive(clap::Subcommand))]
#[serde(tag = "op", rename_all = "kebab-case")]
pub enum ChatAction {
    /// List conversations docked on the active canvas.
    List,
    /// Create a canvas conversation tab.
    New,
    /// Open an existing project conversation.
    Open { id: String },
    /// Select a docked conversation.
    Select { id: String },
    /// Close a secondary conversation tab.
    Close { id: String },
    /// Send a message to the active conversation.
    Send { text: String },
    /// Interrupt the active conversation.
    Stop,
}

impl LayerAction {
    /// These authoring operations were added in protocol v26.
    pub fn inspector_action(&self) -> bool {
        matches!(
            self,
            Self::Shape { .. }
                | Self::ShapeCount { .. }
                | Self::Pen { .. }
                | Self::Pencil { .. }
                | Self::Media { .. }
                | Self::Points { .. }
                | Self::Point { .. }
                | Self::FillRule { .. }
                | Self::Rotate { .. }
                | Self::Flip { .. }
                | Self::Align { .. }
                | Self::Flow { .. }
                | Self::Gap { .. }
                | Self::Padding { .. }
                | Self::LayoutAlign { .. }
                | Self::Sizing { .. }
                | Self::Measure { .. }
                | Self::Colors { .. }
                | Self::ColorOpacity { .. }
                | Self::Radius { .. }
        )
    }
}

impl CanvasCommand {
    /// Older servers append replacements, read JSX as HTML and cap HTML at 512 KiB.
    pub fn needs_code_round_trip(&self) -> bool {
        match self {
            Self::View(ViewAction::Selection) => true,
            Self::Layer(LayerAction::Html { replace, markup, .. })
            | Self::Preview { action: PreviewAction::Layer(LayerAction::Html { replace, markup, .. }), .. } =>
                replace.is_some() || markup.as_deref().is_some_and(|s| s.len() > 512 << 10 || is_jsx(s)),
            _ => false,
        }
    }

    /// Whether the command uses a v29 design-agent verb, which an app before protocol v29 cannot parse.
    pub fn needs_design_verbs(&self) -> bool {
        fn layer(action: &LayerAction) -> bool {
            match action {
                LayerAction::Duplicate { .. }
                | LayerAction::Tree { .. }
                | LayerAction::Find { .. }
                | LayerAction::Info { .. }
                | LayerAction::List { parent: Some(_), .. }
                | LayerAction::Html { .. }
                | LayerAction::Text { runs: Some(_), .. }
                | LayerAction::StyledText { .. }
                | LayerAction::TextRange { .. } => true,
                LayerAction::Style { property, value, pairs, .. } =>
                    property.contains('=') || value.is_none() || !pairs.is_empty(),
                _ => false,
            }
        }
        match self {
            Self::Layer(action) | Self::Preview { action: PreviewAction::Layer(action), .. } => layer(action),
            Self::Page(PageAction::Move { .. } | PageAction::Icon { .. } | PageAction::Divider(_)) => true,
            Self::Fonts { .. } => true,
            Self::ExportJsx { .. } | Self::Styles { .. } | Self::FillImage { .. } => true,
            Self::Comment(
                CommentAction::Show { .. }
                | CommentAction::Reply { .. }
                | CommentAction::Resolve { .. }
                | CommentAction::Reopen { .. }
                | CommentAction::List { page: None, .. }
                | CommentAction::List { status: Some(_), .. },
            ) => true,
            Self::Screenshot { .. } | Self::Export { .. } => true,
            Self::Preview { action: PreviewAction::Screenshot { .. }, .. } => true,
            Self::ImportFigma { .. } | Self::ConnectFigma => true,
            Self::StoreGenerated { .. } => true,
            _ => false,
        }
    }

    /// Older servers do not know these inspector operations.
    pub fn needs_inspector(&self) -> bool {
        match self {
            Self::Layer(a)
            | Self::Preview {
                action: PreviewAction::Layer(a),
                ..
            } => a.inspector_action(),
            Self::View(
                ViewAction::Renderer { .. }
                | ViewAction::Annotate { .. }
                | ViewAction::Toolbar { .. },
            )
            | Self::Effect(
                EffectAction::Kind { .. }
                | EffectAction::Opacity { .. }
                | EffectAction::Reorder { .. },
            )
            | Self::Preview {
                action:
                    PreviewAction::Effect(
                        EffectAction::Kind { .. }
                        | EffectAction::Opacity { .. }
                        | EffectAction::Reorder { .. },
                    ),
                ..
            } => true,
            _ => false,
        }
    }

    /// Whether the command creates or edits a React layer, which an app before protocol v27 cannot parse.
    pub fn needs_react(&self) -> bool {
        fn layer(action: &LayerAction) -> bool {
            match action {
                LayerAction::Code { .. } | LayerAction::Css { .. } => true,
                LayerAction::Add { kind, .. } => kind == "React",
                _ => false,
            }
        }
        match self {
            CanvasCommand::Layer(action)
            | CanvasCommand::Preview {
                action: PreviewAction::Layer(action),
                ..
            } => layer(action),
            _ => false,
        }
    }

    /// Whether the command names Vector layers or SVG, which an app before protocol v25 cannot parse.
    pub fn needs_vectors(&self) -> bool {
        fn layer(action: &LayerAction) -> bool {
            match action {
                LayerAction::Path { .. } => true,
                LayerAction::Add { kind, path, .. } => kind == "Vector" || path.is_some(),
                _ => false,
            }
        }
        match self {
            CanvasCommand::ImportSvg(_) | CanvasCommand::ExportSvg(_) => true,
            CanvasCommand::Layer(action) => layer(action),
            CanvasCommand::Preview { action, .. } => match action {
                PreviewAction::ImportSvg(_) | PreviewAction::ExportSvg(_) => true,
                PreviewAction::Layer(action) => layer(action),
                _ => false,
            },
            _ => false,
        }
    }
}

/// Keep the protocol gate in step with isJsx in jsxMarkup.js.
fn is_jsx(markup: &str) -> bool {
    let whitespace = |c: char| c == '\u{feff}' || (c != '\u{85}' && c.is_whitespace());
    let word = |c: char| c.is_ascii_alphanumeric() || c == '_';
    let start = markup.trim_start_matches(whitespace);
    ["import", "export", "function", "const"].iter().any(|keyword| {
        start.strip_prefix(keyword).is_some_and(|rest| !rest.starts_with(word))
    }) || markup.match_indices("={").any(|(i, _)| {
        let attr = markup[..i].trim_end_matches(|c| word(c) || matches!(c, ':' | '-'));
        attr.len() < i && attr.ends_with(whitespace)
    }) || markup.match_indices('>').any(|(i, _)| {
        markup[i + 1..].trim_start_matches(whitespace).starts_with('{')
    })
}
