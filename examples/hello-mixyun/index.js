export default function activate(api) {
  return api.commands.register({
    id: "hello",
    title: "Hello Mixyun",
    run: () => api.ui.toast("你好，Mixyun！"),
  });
}
