//! Files that appear whole or not at all.

use std::fs::{self, File};
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result};

/// A file being written next to where it will go. Holding it keeps other processes from writing the same one.
pub struct Partial {
    path: PathBuf,
    target: PathBuf,
}

impl Partial {
    /// Fails if another process is writing this file.
    pub fn create(target: &Path) -> Result<(Self, File)> {
        let busy = || format!("another process is writing {}", target.display());
        Self::locked(target, |file| file.try_lock().with_context(busy))
    }

    /// Waits for another process that is writing this file.
    pub fn wait(target: &Path) -> Result<(Self, File)> {
        Self::locked(target, |file| Ok(file.lock()?))
    }

    fn locked(target: &Path, lock: impl Fn(&File) -> Result<()>) -> Result<(Self, File)> {
        let mut path = target.as_os_str().to_owned();
        path.push(".partial");
        let path = PathBuf::from(path);
        loop {
            let file = File::options().create(true).write(true).truncate(false).open(&path)?;
            lock(&file)?;
            // Since we opened it, the process that held it may have finished and given it its final name.
            let mine = file.metadata()?;
            if fs::metadata(&path).is_ok_and(|now| (now.dev(), now.ino()) == (mine.dev(), mine.ino())) {
                file.set_len(0)?; // left by an interrupted run
                return Ok((Self { path, target: target.to_path_buf() }, file));
            }
        }
    }

    /// Make the finished file durable and give it its name.
    pub fn publish(self, file: File) -> Result<()> {
        file.sync_all()?;
        fs::rename(&self.path, &self.target)?;
        File::open(self.target.parent().context("a file needs a directory")?)?.sync_all()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use std::io::Write;
    use std::thread;
    use std::time::Duration;

    use super::*;

    #[test]
    fn waiting_for_a_file_does_not_empty_the_finished_one() {
        let folder = std::env::temp_dir().join(format!("asof-disk-{}", std::process::id()));
        fs::create_dir_all(&folder).unwrap();
        let target = folder.join("lifespans");
        let (partial, mut file) = Partial::create(&target).unwrap();
        assert!(Partial::create(&target).is_err());
        let second = thread::spawn({
            let target = target.clone();
            move || Partial::wait(&target).unwrap() // opens the first one's file and waits for its lock
        });
        thread::sleep(Duration::from_millis(200));
        file.write_all(b"first").unwrap();
        partial.publish(file).unwrap();
        let (partial, mut file) = second.join().unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"first");
        file.write_all(b"second").unwrap();
        partial.publish(file).unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"second");
        fs::remove_dir_all(folder).unwrap();
    }
}
