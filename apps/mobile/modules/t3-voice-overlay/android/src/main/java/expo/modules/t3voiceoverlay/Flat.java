package expo.modules.t3voiceoverlay;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;

/** The few steps through a flatbuffer that reading a tflite file takes. A damaged file throws IndexOutOfBoundsException. */
final class Flat {
    final ByteBuffer b;

    Flat(byte[] file) { b = ByteBuffer.wrap(file).order(ByteOrder.LITTLE_ENDIAN); }

    int root() { return b.getInt(0); }
    int follow(int at) { return at + b.getInt(at); }

    /** Position of a table field, or 0 when it is absent. */
    int field(int table, int index) {
        int vtable = table - b.getInt(table), slot = 4 + 2 * index;
        int offset = slot < b.getShort(vtable) ? b.getShort(vtable + slot) : 0;
        return offset == 0 ? 0 : table + offset;
    }

    /** Position of the length of a vector field, which must be there. */
    int vector(int table, int index) {
        int at = field(table, index);
        if (at == 0) throw new IndexOutOfBoundsException("no field " + index);
        return follow(at);
    }

    /** One table out of a vector of tables. */
    int table(int vector, int i) { return follow(vector + 4 + 4 * i); }

    int[] ints(int table, int index) {
        int v = vector(table, index);
        int[] out = new int[b.getInt(v)];
        for (int i = 0; i < out.length; i++) out[i] = b.getInt(v + 4 + 4 * i);
        return out;
    }
}
