const form = document.querySelector("form");
const output = document.querySelector("output");
const button = form.querySelector("[type=submit]");
form.querySelector("[type=button]").onclick = () => window.close();
form.onsubmit = async event => {
    event.preventDefault();
    if (button.disabled) return;
    button.disabled = true;
    output.textContent = "正在验证模型权限…";
    try {
        const message = await window.saveChannel(form.querySelector("input").value);
        if (message) output.textContent = message;
        else { form.reset(); window.close(); }
    } catch { output.textContent = "暂时无法连接或保存，请检查网络和本机存储。"; }
    finally { button.disabled = false; }
};
