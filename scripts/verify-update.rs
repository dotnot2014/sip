// [INPUT]: NSH 打包使用的 nsh_updater、上版应用、签名清单和当前架构。
// [OUTPUT]: 由客户端选择增量包，重建本次更新的 tar。校验同版不更新与完整包入口。
// [POS]: 只读候选包。ci_verify.py 在临时目录比对完整包，绝不安装到日用目录。
// [PROTOCOL]: Update this header on change, then check AGENTS.md
use nsh_updater::{Config, delta};
use std::{env, fs, io::BufWriter, path::Path};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<_> = env::args().collect();
    let [_, config, out, platform, app, dest, version] = args.as_slice() else {
        return Err("需要配置、产物目录、平台、旧应用、目标和新版本".into());
    };
    let mut client = Config::parse(&fs::read(config)?)?;
    let dir = Path::new(out);
    let manifest = fs::read(dir.join("latest.json"))?;
    let signature = fs::read(dir.join("latest.json.sig"))?;
    let release = client
        .check(&manifest, Some(&signature), platform)?
        .ok_or("没有匹配的更新")?;
    let url = format!("https://github.com/joeseesun/sip/releases/download/v{version}");
    assert_eq!(&release.version, version);
    assert_eq!(
        release.url,
        format!("{url}/Sip-{version}-{platform}.tar.gz")
    );
    assert!(release.sha256.is_some() && release.size.is_some());
    let patch = release.delta.ok_or("上一个正式版没有匹配的差分包")?;
    assert_eq!(patch.from, client.version);
    let name = format!("Sip-{version}-{platform}.from-{}.patch", patch.from);
    assert_eq!(patch.url, format!("{url}/{name}"));
    let mut base = Vec::new();
    assert_eq!(delta::base(Path::new(app), &mut base)?, patch.base);
    delta::apply(
        &base,
        fs::File::open(dir.join(name))?,
        BufWriter::new(fs::File::create(dest)?),
        &patch.result,
    )?;
    client.version.clone_from(version);
    assert!(
        client
            .check(&manifest, Some(&signature), platform)?
            .is_none()
    );
    Ok(())
}
