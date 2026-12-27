package app.crosstalk.android

import java.io.File
import java.util.zip.ZipFile
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class FolderTest {
    @get:Rule val scratch = TemporaryFolder()
    private class Example(private val leaf: Entry) : FolderReader {
        override fun root() = Entry("root", "Seeds", true)
        override fun children(id: String) = when (id) {
            "root" -> listOf(Entry("skip", ".git", true), Entry("junk", "Thumbs.db", false),
                Entry("all", "Tropical", true))
            "all" -> listOf(leaf)
            else -> error("Unexpected traversal")
        }
        override fun open(id: String) = "test".byteInputStream()
    }

    @Test fun preservesNestedNamesAndSkipsProjectJunk() = runBlocking {
        val result = packFolder(Example(Entry("note", "Café.txt", false, 4)), scratch.root)
        assertEquals(setOf(".git"), result.skipped)
        assertEquals("Seeds.zip", result.file.name)
        ZipFile(result.file).use {
            val only = it.entries().asSequence().single()
            assertEquals("Seeds/Tropical/Café.txt", only.name)
            assertEquals("test", it.getInputStream(only).bufferedReader().readText())
        }
    }

    @Test fun neverAttachPartialDirectories() {
        for (leaf in listOf(Entry("note", "../bad", false), Entry("root", "cycle", true),
            Entry("note", "short.txt", false, 5), Entry("note", "gone.txt", false, 2))) {
            assertThrows(Exception::class.java) { runBlocking { packFolder(Example(leaf), scratch.root) } }
            assertEquals(emptyList<File>(), scratch.root.listFiles()?.toList())
        }
    }
}
