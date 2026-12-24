cmake_minimum_required(VERSION 3.16)
project(nicotine_tree_sitter_bash LANGUAGES C)

# The Tree-sitter runtime and generated Bash grammar are bundled together so
# NodeBox does not depend on a system installation or Node's add-on ABI.
add_library(nicotine_tree_sitter_bash SHARED
  core/lib/src/lib.c
  bash/src/parser.c
  bash/src/scanner.c)
target_include_directories(nicotine_tree_sitter_bash PRIVATE
  core/lib/include core/lib/src bash/src)
set_target_properties(nicotine_tree_sitter_bash PROPERTIES
  C_STANDARD 11 C_STANDARD_REQUIRED YES WINDOWS_EXPORT_ALL_SYMBOLS YES)
if(MINGW)
  # The generated grammar explicitly exports its entry point. Without this,
  # MinGW stops auto-exporting the runtime's C API from the same DLL.
  target_link_options(nicotine_tree_sitter_bash PRIVATE "-Wl,--export-all-symbols")
endif()
